mod common;

use common::generate_clip;
use movie_shadowing_studio_lib::services::db::Database;
use movie_shadowing_studio_lib::services::library::{entry_to_dto, import_movie};

#[test]
fn imports_mp4_with_metadata_and_thumbnail() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Sample Movie.mp4", 6);
    let db = Database::open_in_memory().unwrap();
    let thumbnails = dir.path().join("thumbnails");

    let movie = import_movie(&db, &thumbnails, video.to_str().unwrap()).unwrap();
    assert_eq!(movie.title, "Sample Movie");
    assert_eq!(movie.file_path, video.to_str().unwrap());
    assert!(movie.file_size.unwrap() > 0);
    assert!(
        movie.duration_ms.unwrap() > 4_000,
        "duration was {:?}",
        movie.duration_ms
    );
    let thumbnail = movie.thumbnail_path.clone().expect("thumbnail should be generated");
    let thumbnail_path = std::path::Path::new(&thumbnail);
    assert!(thumbnail_path.is_file());
    assert!(thumbnail_path.starts_with(&thumbnails));
    // The original movie is still in place and was not copied into the app.
    assert!(video.is_file());

    let entry = db.get_entry(movie.id).unwrap().unwrap();
    let dto = entry_to_dto(entry);
    assert!(dto.thumbnail_data_url.unwrap().starts_with("data:image/jpeg;base64,"));
}

#[test]
fn imports_mkv() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Sample Movie (MKV).mkv", 5);
    let db = Database::open_in_memory().unwrap();
    let thumbnails = dir.path().join("thumbnails");

    let movie = import_movie(&db, &thumbnails, video.to_str().unwrap()).unwrap();
    assert_eq!(movie.title, "Sample Movie (MKV)");
    assert!(movie.duration_ms.unwrap() > 3_000);
    assert!(movie.file_size.unwrap() > 0);
    assert_eq!(db.list_library().unwrap().len(), 1);
}

#[test]
fn handles_paths_with_spaces_and_non_english_characters() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("Mi carpeta de películas ñ");
    let video = generate_clip(&folder, "Película de práctica 中文 日本語.mp4", 4);
    assert!(video.is_file());
    let db = Database::open_in_memory().unwrap();

    let movie = import_movie(&db, &dir.path().join("thumbs"), video.to_str().unwrap()).unwrap();
    assert_eq!(movie.title, "Película de práctica 中文 日本語");
    assert_eq!(movie.file_path, video.to_str().unwrap());
    assert!(movie.duration_ms.unwrap() > 2_000);
    assert!(std::path::Path::new(movie.thumbnail_path.as_deref().unwrap()).is_file());
}

#[test]
fn accepts_quoted_paths() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Quoted Movie.mov", 3);
    let db = Database::open_in_memory().unwrap();
    let quoted = format!("\"{}\"", video.to_str().unwrap());
    let movie = import_movie(&db, &dir.path().join("thumbs"), &quoted).unwrap();
    assert_eq!(movie.file_path, video.to_str().unwrap());
}

#[test]
fn rejects_empty_and_invalid_paths() {
    let db = Database::open_in_memory().unwrap();
    let thumbs = tempfile::tempdir().unwrap();

    let empty = import_movie(&db, thumbs.path(), "   ").unwrap_err();
    assert_eq!(empty.code, "INVALID_PATH");

    let missing = import_movie(
        &db,
        thumbs.path(),
        r"C:\definitely\missing\movie with spaces.mp4",
    )
    .unwrap_err();
    assert_eq!(missing.code, "FILE_NOT_FOUND");

    let directory = import_movie(&db, thumbs.path(), r"C:\Windows").unwrap_err();
    assert_eq!(directory.code, "NOT_A_FILE");

    assert!(db.list_library().unwrap().is_empty());
}

#[test]
fn rejects_missing_file_after_import_directory_disappears() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Vanishing.mp4", 3);
    let db = Database::open_in_memory().unwrap();
    import_movie(&db, &dir.path().join("thumbs"), video.to_str().unwrap()).unwrap();
    std::fs::remove_file(&video).unwrap();
    // Re-importing a path whose file is gone reports a clean error.
    let error = import_movie(&db, &dir.path().join("thumbs"), video.to_str().unwrap()).unwrap_err();
    assert_eq!(error.code, "FILE_NOT_FOUND");
}

#[test]
fn rejects_unsupported_formats() {
    let dir = tempfile::tempdir().unwrap();
    let text_file = dir.path().join("notes.txt");
    std::fs::write(&text_file, "hello").unwrap();
    let no_extension = dir.path().join("movie-without-extension");
    std::fs::write(&no_extension, "hello").unwrap();
    let db = Database::open_in_memory().unwrap();

    let text_error = import_movie(&db, &dir.path().join("thumbs"), text_file.to_str().unwrap()).unwrap_err();
    assert_eq!(text_error.code, "UNSUPPORTED_FORMAT");

    let extension_error =
        import_movie(&db, &dir.path().join("thumbs"), no_extension.to_str().unwrap()).unwrap_err();
    assert_eq!(extension_error.code, "UNSUPPORTED_FORMAT");
}

#[test]
fn importing_twice_reuses_the_same_record_and_thumbnail() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Twice.mp4", 4);
    let db = Database::open_in_memory().unwrap();
    let thumbs = dir.path().join("thumbs");

    let first = import_movie(&db, &thumbs, video.to_str().unwrap()).unwrap();
    let second = import_movie(&db, &thumbs, video.to_str().unwrap()).unwrap();
    assert_eq!(first.id, second.id);
    assert_eq!(first.thumbnail_path, second.thumbnail_path);
    assert_eq!(db.list_library().unwrap().len(), 1);
}

#[test]
fn removing_from_library_never_deletes_the_original_file() {
    let dir = tempfile::tempdir().unwrap();
    let video = generate_clip(dir.path(), "Keep Me.mp4", 3);
    let db = Database::open_in_memory().unwrap();
    let movie = import_movie(&db, &dir.path().join("thumbs"), video.to_str().unwrap()).unwrap();
    let thumbnail = db.remove_movie(movie.id).unwrap().unwrap();
    db.upsert_progress(movie.id, 1_000).ok();

    assert!(video.is_file());
    assert!(db.get_movie(movie.id).unwrap().is_none());
    assert!(std::path::Path::new(&thumbnail).is_file());
}

/// Windows still lists such a file, but no program can read it.
#[test]
fn a_movie_that_cannot_be_read_is_not_imported() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("locked.mkv");
    std::fs::write(&path, vec![1u8; 300_000]).unwrap();
    let locked = std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
    let db = Database::open_in_memory().unwrap();
    let error = import_movie(&db, dir.path(), path.to_str().unwrap()).unwrap_err();
    assert_eq!(error.code, "FILE_NOT_READABLE");
    assert!(db.list_library().unwrap().is_empty());
    drop(locked);
    assert!(import_movie(&db, dir.path(), path.to_str().unwrap()).is_ok());
}
