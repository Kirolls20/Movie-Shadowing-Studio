use super::blocking;
use crate::error::AppResult;
use crate::services::vocabulary::{
    read_scene, remove_scene, save_scene, Grade, NewVocabulary, SavedVocabulary, SceneMedia,
    VocabularyEntry,
};
use crate::state::{lock_player, AppState};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn scenes_dir(state: &AppState) -> PathBuf {
    state.data_dir.join("vocabulary")
}

/// Saves a word or phrase at once; its sound and picture follow in the background.
#[tauri::command]
pub async fn vocabulary_add(app: AppHandle, item: NewVocabulary) -> AppResult<SavedVocabulary> {
    blocking(move || {
        let state = app.state::<AppState>();
        let saved = state.db.add_vocabulary(&item)?;
        if saved.created {
            let player = {
                let slot = lock_player(&state);
                slot.player.clone().filter(|_| slot.movie_id == Some(item.movie_id))
            };
            let movie = state.db.get_movie(item.movie_id)?;
            let folder = scenes_dir(&state);
            let entry = saved.entry.clone();
            std::thread::spawn(move || {
                let stream = player.and_then(|player| player.selected_audio_stream());
                if let Some(movie) = movie {
                    save_scene(&folder, &movie.file_path, &entry, stream);
                }
            });
        }
        Ok(saved)
    })
    .await
}

#[tauri::command]
pub async fn vocabulary_list(app: AppHandle) -> AppResult<Vec<VocabularyEntry>> {
    blocking(move || app.state::<AppState>().db.list_vocabulary()).await
}

#[tauri::command]
pub async fn vocabulary_set_note(app: AppHandle, id: i64, note: String) -> AppResult<VocabularyEntry> {
    blocking(move || app.state::<AppState>().db.set_vocabulary_note(id, &note)).await
}

#[tauri::command]
pub async fn vocabulary_review(app: AppHandle, id: i64, grade: Grade) -> AppResult<VocabularyEntry> {
    blocking(move || app.state::<AppState>().db.review_vocabulary(id, grade)).await
}

#[tauri::command]
pub async fn vocabulary_remove(app: AppHandle, id: i64) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        state.db.remove_vocabulary(id)?;
        remove_scene(&scenes_dir(&state), id);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn vocabulary_scene(app: AppHandle, id: i64) -> AppResult<SceneMedia> {
    blocking(move || Ok(read_scene(&scenes_dir(&app.state::<AppState>()), id))).await
}
