use movie_shadowing_studio_lib::services::db::Database;
use std::time::Duration;

fn temp_db_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("nested").join("library.db")
}

#[test]
fn initializes_database_and_runs_migrations() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(temp_db_path(&dir)).unwrap();
    assert_eq!(db.applied_migrations().unwrap(), vec![1, 2, 3, 4, 5]);
    assert!(db.list_library().unwrap().is_empty());
}

#[test]
fn migrations_are_not_reapplied_on_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = temp_db_path(&dir);
    {
        let db = Database::open(&path).unwrap();
        assert_eq!(db.applied_migrations().unwrap(), vec![1, 2, 3, 4, 5]);
    }
    {
        let db = Database::open(&path).unwrap();
        assert_eq!(db.applied_migrations().unwrap(), vec![1, 2, 3, 4, 5]);
    }
}

#[test]
fn inserts_and_retrieves_a_movie() {
    let db = Database::open_in_memory().unwrap();
    let movie = db
        .upsert_movie(
            "Sample Movie",
            r"C:\Movies\Sample Movie.mp4",
            Some(120_000),
            Some(1_500_000),
            Some(r"C:\data\thumb.jpg"),
        )
        .unwrap();
    assert!(movie.id > 0);
    assert_eq!(movie.title, "Sample Movie");
    assert_eq!(movie.duration_ms, Some(120_000));
    assert_eq!(movie.file_size, Some(1_500_000));
    assert!(!movie.created_at.is_empty());
    assert!(!movie.updated_at.is_empty());

    let loaded = db.get_movie(movie.id).unwrap().unwrap();
    assert_eq!(loaded, movie);

    let list = db.list_library().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].movie, movie);
    assert_eq!(list[0].progress_ms, 0);
    assert!(list[0].progress_updated_at.is_none());
}

#[test]
fn importing_the_same_path_updates_instead_of_duplicating() {
    let db = Database::open_in_memory().unwrap();
    let first = db
        .upsert_movie("Old title", r"C:\Movies\Film.mkv", None, Some(100), None)
        .unwrap();
    let second = db
        .upsert_movie("New title", r"C:\Movies\Film.mkv", Some(90_000), Some(200), None)
        .unwrap();
    assert_eq!(first.id, second.id);
    assert_eq!(second.title, "New title");
    assert_eq!(second.duration_ms, Some(90_000));
    assert_eq!(db.list_library().unwrap().len(), 1);
}

#[test]
fn updates_progress_and_persists_after_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = temp_db_path(&dir);
    let movie_id;
    {
        let db = Database::open(&path).unwrap();
        let movie = db
            .upsert_movie("Persisted Movie", r"C:\Movies\Persisted Movie.mp4", Some(600_000), Some(10), None)
            .unwrap();
        movie_id = movie.id;
        db.upsert_progress(movie_id, 42_500).unwrap();
        assert_eq!(db.get_progress(movie_id).unwrap().unwrap().position_ms, 42_500);
    }
    // Simulates an application restart: a new Database instance on the same file.
    {
        let db = Database::open(&path).unwrap();
        let movie = db.get_movie(movie_id).unwrap().unwrap();
        assert_eq!(movie.title, "Persisted Movie");
        let progress = db.get_progress(movie_id).unwrap().unwrap();
        assert_eq!(progress.position_ms, 42_500);
        assert!(!progress.updated_at.is_empty());
    }
}

#[test]
fn progress_is_upserted_not_duplicated() {
    let db = Database::open_in_memory().unwrap();
    let movie = db.upsert_movie("M", r"C:\m.mp4", None, None, None).unwrap();
    db.upsert_progress(movie.id, 1_000).unwrap();
    db.upsert_progress(movie.id, 2_000).unwrap();
    db.upsert_progress(movie.id, 3_000).unwrap();
    assert_eq!(db.get_progress(movie.id).unwrap().unwrap().position_ms, 3_000);
    let entry = db.get_entry(movie.id).unwrap().unwrap();
    assert_eq!(entry.progress_ms, 3_000);
}

#[test]
fn negative_progress_is_clamped_to_zero() {
    let db = Database::open_in_memory().unwrap();
    let movie = db.upsert_movie("M", r"C:\m.mp4", None, None, None).unwrap();
    db.upsert_progress(movie.id, -500).unwrap();
    assert_eq!(db.get_progress(movie.id).unwrap().unwrap().position_ms, 0);
}

#[test]
fn progress_for_unknown_movie_is_rejected_by_foreign_key() {
    let db = Database::open_in_memory().unwrap();
    let error = db.upsert_progress(9_999, 1_000).unwrap_err();
    assert_eq!(error.code, "DATABASE_ERROR");
}

#[test]
fn removing_a_movie_deletes_record_and_progress_but_not_the_media_file() {
    let dir = tempfile::tempdir().unwrap();
    let media_file = dir.path().join("original.mp4");
    std::fs::write(&media_file, b"not a real movie, just a placeholder").unwrap();
    let db = Database::open(&temp_db_path(&dir)).unwrap();
    let movie = db
        .upsert_movie(
            "Original",
            media_file.to_str().unwrap(),
            None,
            Some(10),
            Some(r"C:\data\thumb.jpg"),
        )
        .unwrap();
    db.upsert_progress(movie.id, 5_000).unwrap();

    let thumbnail = db.remove_movie(movie.id).unwrap();
    assert_eq!(thumbnail.as_deref(), Some(r"C:\data\thumb.jpg"));
    assert!(db.get_movie(movie.id).unwrap().is_none());
    assert!(db.get_progress(movie.id).unwrap().is_none());
    // The original media file is untouched.
    assert!(media_file.is_file());
    assert_eq!(
        std::fs::read(&media_file).unwrap(),
        b"not a real movie, just a placeholder"
    );
}

#[test]
fn recent_and_continue_watching_queries_follow_progress_rules() {
    let db = Database::open_in_memory().unwrap();
    let untouched = db.upsert_movie("Untouched", r"C:\a.mp4", Some(100_000), None, None).unwrap();
    let started = db.upsert_movie("Started", r"C:\b.mp4", Some(100_000), None, None).unwrap();
    let finished = db.upsert_movie("Finished", r"C:\c.mp4", Some(100_000), None, None).unwrap();

    db.upsert_progress(untouched.id, 0).unwrap();
    std::thread::sleep(Duration::from_millis(15));
    db.upsert_progress(started.id, 40_000).unwrap();
    std::thread::sleep(Duration::from_millis(15));
    db.upsert_progress(finished.id, 100_000).unwrap();

    let recent = db.recent_movies(10).unwrap();
    let recent_ids: Vec<i64> = recent.iter().map(|entry| entry.movie.id).collect();
    assert_eq!(recent_ids, vec![finished.id, started.id, untouched.id]);

    let in_progress = db.continue_watching(10).unwrap();
    let progress_ids: Vec<i64> = in_progress.iter().map(|entry| entry.movie.id).collect();
    assert_eq!(progress_ids, vec![started.id]);
}

#[test]
fn duration_from_player_is_stored() {
    let db = Database::open_in_memory().unwrap();
    let movie = db.upsert_movie("M", r"C:\m.mp4", None, None, None).unwrap();
    db.set_duration(movie.id, 61_000).unwrap();
    assert_eq!(db.get_movie(movie.id).unwrap().unwrap().duration_ms, Some(61_000));
    db.set_duration(movie.id, 0).unwrap();
    assert_eq!(db.get_movie(movie.id).unwrap().unwrap().duration_ms, Some(61_000));
}
