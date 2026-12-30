//! Subtitles inside a movie become a study file, without changing the movie.

mod common;

use common::{generate_clip, hide_console};
use movie_shadowing_studio_lib::services::embedded_subtitles::{clean_srt, extract, is_picture_codec};
use std::process::Command;

#[test]
fn cleans_what_the_study_parser_would_reject() {
    let text = "1\r\n00:00:01,000 --> 00:00:02,000\r\n{\\an8}<font color=\"#fff\">Hello</font> <i>there</i>\r\n\r\n\
                2\r\n00:00:03,000 --> 00:00:04,000\r\n\r\n\r\n\
                3\r\n00:00:05,000 --> 00:00:05,000\r\nNo duration\r\n\r\n\
                4\r\n00:00:06,000 --> 00:00:07,000\r\nIn\r\n\r\n1999\r\n";
    assert_eq!(
        clean_srt(text),
        "1\n00:00:01,000 --> 00:00:02,000\nHello <i>there</i>\n\n\
         2\n00:00:06,000 --> 00:00:07,000\nIn\n1999\n\n"
    );
    assert!(is_picture_codec("hdmv_pgs_subtitle") && !is_picture_codec("subrip"));
}

#[test]
fn extracts_a_track_and_reuses_the_copy() {
    let dir = tempfile::tempdir().unwrap();
    let clip = generate_clip(dir.path(), "clip.mp4", 4);
    let srt = dir.path().join("in.srt");
    std::fs::write(&srt, "1\n00:00:01,500 --> 00:00:02,500\nFirst line\n\n2\n00:00:03,000 --> 00:00:03,900\nSecond\n").unwrap();
    let movie = dir.path().join("movie.mkv");
    let mut mux = Command::new("ffmpeg");
    mux.args(["-y", "-v", "error", "-i"]).arg(&clip).arg("-i").arg(&srt);
    mux.args(["-map", "0", "-map", "1", "-c", "copy", "-c:s", "ass"]).arg(&movie);
    hide_console(&mut mux);
    assert!(mux.status().unwrap().success());
    let before = std::fs::read(&movie).unwrap();

    let output = dir.path().join("subtitles/movie-1/embedded-2.srt");
    extract(movie.to_str().unwrap(), 2, &output).unwrap();
    let text = std::fs::read_to_string(&output).unwrap();
    assert!(text.contains("00:00:01,500 --> 00:00:02,500\nFirst line"), "{text}");
    assert_eq!(std::fs::read(&movie).unwrap(), before);

    std::fs::remove_file(&movie).unwrap();
    extract(movie.to_str().unwrap(), 2, &output).expect("the finished copy is reused");
    let missing = dir.path().join("subtitles/other.srt");
    assert!(extract(movie.to_str().unwrap(), 2, &missing).is_err());
    assert!(!missing.exists());
}
