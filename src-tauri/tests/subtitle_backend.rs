//! End-to-end test of the Python/FastAPI subtitle sidecar started from Rust.

use movie_shadowing_studio_lib::services::db::Database;
use movie_shadowing_studio_lib::services::pybackend::PythonBackend;
use std::io::{Read, Write};
use std::net::TcpStream;

fn http(base_url: &str, method: &str, path: &str, body: Option<&str>) -> (u16, String) {
    let address = base_url.trim_start_matches("http://");
    let mut stream = TcpStream::connect(address).expect("backend should accept connections");
    let payload = body.unwrap_or("");
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.len()
    );
    stream
        .write_all(request.as_bytes())
        .expect("request should be written");
    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .expect("response should be read");
    let status = response
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    let body = response
        .split("\r\n\r\n")
        .nth(1)
        .unwrap_or("")
        .to_string();
    (status, body)
}

#[test]
fn python_backend_starts_parses_subtitles_and_shares_the_app_database() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("library.db");
    let logs = dir.path().join("logs");

    // Rust owns the schema: opening the database runs migrations 0001 + 0002.
    let movie = {
        let db = Database::open(&db_path).unwrap();
        db.upsert_movie(
            "Sample Movie",
            r"C:\Movies\Sample Movie.mp4",
            Some(60_000),
            Some(1000),
            None,
        )
        .unwrap()
    };

    let backend = PythonBackend::new();
    let base_url = backend
        .ensure_started(&db_path, &logs)
        .expect("Python backend should start (needs Python 3 with fastapi and uvicorn)");

    let (status, body) = http(&base_url, "GET", "/health", None);
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("\"ok\""), "{body}");

    // Import an SRT file with spaces and non-English characters in its path.
    let srt_path = dir.path().join("Sample Movie ü 中文.en.srt");
    std::fs::write(
        &srt_path,
        "1\n00:00:01,000 --> 00:00:02,000\nHello there.\n\n2\n00:00:03,000 --> 00:00:04,000\nSecond line.\n",
    )
    .unwrap();
    let payload = serde_json::json!({ "path": srt_path.to_string_lossy() }).to_string();
    let (status, body) = http(
        &base_url,
        "POST",
        &format!("/api/movies/{}/subtitle-files", movie.id),
        Some(&payload),
    );
    assert_eq!(status, 200, "{body}");
    let detail: serde_json::Value = serde_json::from_str(&body).unwrap();
    let file_id = detail["id"].as_i64().expect("file id");
    assert_eq!(detail["movieId"], movie.id);
    assert_eq!(detail["segmentCount"], 2);
    assert_eq!(detail["segments"][0]["text"], "Hello there.");
    assert_eq!(detail["segments"][0]["startMs"], 1000);
    assert_eq!(
        detail["segments"][0]["id"].as_str().unwrap(),
        format!("file-{file_id}#0")
    );

    // Invalid SRT gives a clean 422 error.
    let broken = dir.path().join("broken.srt");
    std::fs::write(&broken, "not subtitles").unwrap();
    let payload = serde_json::json!({ "path": broken.to_string_lossy() }).to_string();
    let (status, body) = http(
        &base_url,
        "POST",
        &format!("/api/movies/{}/subtitle-files", movie.id),
        Some(&payload),
    );
    assert_eq!(status, 422, "{body}");
    assert!(body.contains("INVALID_SRT"), "{body}");

    // Subtitle offset is stored in the same SQLite file that Rust reads.
    let (status, body) = http(
        &base_url,
        "PATCH",
        &format!("/api/subtitle-files/{file_id}/offset"),
        Some(r#"{"deltaMs":250}"#),
    );
    assert_eq!(status, 200, "{body}");
    let shifted: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(shifted["offsetMs"], 250);
    assert_eq!(shifted["segments"][0]["startMs"], 1250);
    assert_eq!(shifted["segments"][0]["endMs"], 2250);

    let conn = rusqlite::Connection::open(&db_path).unwrap();
    let stored: i64 = conn
        .query_row(
            "SELECT offset_ms FROM subtitle_files WHERE id = ?1",
            [file_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, 250);
    drop(conn);

    // Restart the backend: the subtitle file and offset are still there.
    backend.stop();
    let restarted = PythonBackend::new();
    let base_url = restarted
        .ensure_started(&db_path, &logs)
        .expect("Python backend should restart");
    let (status, body) = http(&base_url, "GET", &format!("/api/subtitle-files/{file_id}"), None);
    assert_eq!(status, 200, "{body}");
    let again: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(again["offsetMs"], 250);
    assert_eq!(again["segments"][1]["text"], "Second line.");

    restarted.stop();
}
