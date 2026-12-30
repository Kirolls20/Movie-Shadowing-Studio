//! Saving words from lines, reviewing them, and keeping their scene.

mod common;

use common::generate_clip;
use movie_shadowing_studio_lib::services::db::Database;
use movie_shadowing_studio_lib::services::vocabulary::{
    read_scene, remove_scene, save_scene, schedule, Grade, NewVocabulary,
};

fn item(movie_id: i64, text: &str) -> NewVocabulary {
    NewVocabulary {
        text: text.into(),
        note: String::new(),
        sentence: "We have to\nfigure it out.".into(),
        movie_id,
        start_ms: 1000,
        end_ms: 3000,
    }
}

fn library() -> (Database, i64) {
    let db = Database::open_in_memory().unwrap();
    let movie = db.upsert_movie("Film", r"C:\Film.mkv", None, None, None).unwrap();
    (db, movie.id)
}

#[test]
fn good_answers_wait_longer_and_mistakes_start_again() {
    let days = |level, grade| (schedule(level, grade).0, (schedule(level, grade).1 + 240) / 1440);
    assert_eq!(days(0, Grade::Good), (1, 1));
    assert_eq!(days(1, Grade::Good), (2, 3));
    assert_eq!(days(0, Grade::Easy), (2, 3));
    assert_eq!(days(7, Grade::Easy), (7, 120));
    assert_eq!(schedule(6, Grade::Again), (0, 10));
}

#[test]
fn saves_once_reviews_and_survives_removing_the_movie() {
    let (db, movie) = library();
    let first = db.add_vocabulary(&item(movie, " Figure  it out ")).unwrap();
    assert!(first.created && first.entry.due);
    assert_eq!(first.entry.text, "Figure it out");
    assert_eq!(first.entry.sentence, "We have to figure it out.");

    let reviewed = db.review_vocabulary(first.entry.id, Grade::Good).unwrap();
    assert_eq!((reviewed.level, reviewed.reviews, reviewed.due), (1, 1, false));
    assert_eq!((reviewed.good_days, reviewed.easy_days), (3, 7));

    let mut again = item(movie, "figure it out");
    again.note = "find the answer".into();
    let second = db.add_vocabulary(&again).unwrap();
    assert!(!second.created);
    assert_eq!((second.entry.id, second.entry.level), (first.entry.id, 1));
    assert_eq!(second.entry.note, "find the answer");

    db.remove_movie(movie).unwrap();
    let list = db.list_vocabulary().unwrap();
    assert_eq!((list.len(), list[0].movie_id, list[0].movie_title.as_str()), (1, None, "Film"));
    db.remove_vocabulary(first.entry.id).unwrap();
    assert!(db.list_vocabulary().unwrap().is_empty());
    assert!(db.review_vocabulary(first.entry.id, Grade::Good).is_err());
}

#[test]
fn rejects_empty_text_and_unknown_movies() {
    let (db, movie) = library();
    assert!(db.add_vocabulary(&item(movie, "  ")).is_err());
    assert!(db.add_vocabulary(&item(movie, &"a".repeat(301))).is_err());
    assert!(db.add_vocabulary(&item(movie + 1, "word")).is_err());
}

#[test]
fn keeps_the_line_of_another_subtitle_language() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("library.db");
    let db = Database::open(&path).unwrap();
    let movie = db.upsert_movie("Film", r"C:\Film.mkv", None, None, None).unwrap().id;
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO subtitle_files (id, movie_id, file_path, language, offset_ms, selected, created_at, updated_at) \
             VALUES (1, {movie}, 'en.srt', 'en', 0, 1, '', ''), (2, {movie}, 'ar.srt', 'ar', 500, 0, '', ''); \
             INSERT INTO subtitle_segments (file_id, sequence, start_ms, end_ms, text) VALUES \
             (1, 0, 1000, 3000, 'English'), (2, 0, 0, 600, 'قبل'), (2, 1, 600, 2400, 'علينا\nأن نفهم'), (2, 2, 2450, 4000, 'بعد');"
        ))
        .unwrap();
    let saved = db.add_vocabulary(&item(movie, "figure")).unwrap();
    assert_eq!(saved.entry.translation.as_deref(), Some("علينا أن نفهم"));

    // Imported files have no language: another writing system is a translation,
    // a second English file is not.
    let raw = rusqlite::Connection::open(&path).unwrap();
    raw.execute("UPDATE subtitle_files SET language = NULL", []).unwrap();
    let saved = db.add_vocabulary(&item(movie, "it")).unwrap();
    assert_eq!(saved.entry.translation.as_deref(), Some("علينا أن نفهم"));
    raw.execute("UPDATE subtitle_segments SET text = 'Same language' WHERE file_id = 2", []).unwrap();
    let saved = db.add_vocabulary(&item(movie, "out")).unwrap();
    assert_eq!(saved.entry.translation, None);
}

#[test]
fn keeps_sound_and_picture_of_the_line() {
    let dir = tempfile::tempdir().unwrap();
    let clip = generate_clip(dir.path(), "clip.mp4", 5);
    let (db, movie) = library();
    let entry = db.add_vocabulary(&item(movie, "word")).unwrap().entry;
    let folder = dir.path().join("vocabulary");
    save_scene(&folder, clip.to_str().unwrap(), &entry, None);
    let scene = read_scene(&folder, entry.id);
    assert!(scene.image.is_some() && scene.audio.is_some());
    remove_scene(&folder, entry.id);
    assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);

    save_scene(&folder, "missing.mkv", &entry, None);
    let scene = read_scene(&folder, entry.id);
    assert!(scene.image.is_none() && scene.audio.is_none());
}
