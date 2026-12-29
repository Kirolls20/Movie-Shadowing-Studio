//! Cinema display geometry, per-movie storage and black border detection.

mod common;

use common::{hide_console, mpv_exe};
use movie_shadowing_studio_lib::services::cropdetect::{
    detect_black_bars, evaluate_samples, parse_visible_area, VisibleArea,
};
use movie_shadowing_studio_lib::services::db::Database;
use movie_shadowing_studio_lib::services::display::{
    display_properties, subtitle_properties, CinemaDisplay, CinemaSubtitleStyle, SourceVideo,
    VideoTransform,
};
use serde_json::{json, Value};
use std::path::Path;
use std::process::{Command, Stdio};

const FULL_HD: Option<(f64, f64)> = Some((1920.0, 1080.0));

fn source(width: i64, height: i64) -> Option<SourceVideo> {
    SourceVideo::from_params(&json!({ "w": width, "h": height, "dw": width, "dh": height }))
}

fn value(properties: &[(&'static str, Value)], name: &str) -> Value {
    let found = properties.iter().find(|(key, _)| *key == name);
    found.unwrap_or_else(|| panic!("{name} is not set")).1.clone()
}

fn number(properties: &[(&'static str, Value)], name: &str) -> f64 {
    value(properties, name).as_f64().unwrap()
}

#[test]
fn crop_uses_all_four_edges_and_needs_the_source_size() {
    let display = CinemaDisplay {
        crop_top_percent: 10.0,
        crop_bottom_percent: 5.0,
        crop_left_percent: 12.5,
        crop_right_percent: 12.5,
        ..CinemaDisplay::default()
    };
    let properties = display_properties(&display, source(1920, 1080), FULL_HD);
    assert_eq!(value(&properties, "video-crop"), json!("1440x918+240+108"));
    // No file yet: a crop from the previous movie must not survive.
    let properties = display_properties(&display, None, FULL_HD);
    assert_eq!(value(&properties, "video-crop"), json!(""));
}

#[test]
fn zoom_position_stops_at_the_edge_of_the_picture() {
    let zoom = |zoom_percent, pan_x_percent, pan_y_percent| CinemaDisplay {
        mode: "zoom".into(),
        zoom_percent,
        pan_x_percent,
        pan_y_percent,
        ..CinemaDisplay::default()
    };
    // 200% of a 16:9 movie on 16:9: half the picture is outside, a quarter per side.
    let properties = display_properties(&zoom(200.0, 100.0, -100.0), source(1280, 720), FULL_HD);
    assert!((number(&properties, "video-zoom") - 1.0).abs() < 1e-9);
    assert!((number(&properties, "video-pan-x") - 0.25).abs() < 1e-9);
    assert!((number(&properties, "video-pan-y") + 0.25).abs() < 1e-9);
    // 21:9 at 110% is still smaller than the screen height: no vertical movement.
    let properties = display_properties(&zoom(110.0, 0.0, 100.0), source(1720, 720), FULL_HD);
    assert_eq!(number(&properties, "video-pan-y"), 0.0);
    // Other modes ignore zoom and position.
    let mut fill = zoom(200.0, 100.0, 100.0);
    fill.mode = "fill".into();
    let properties = display_properties(&fill, source(1280, 720), FULL_HD);
    assert_eq!(number(&properties, "video-zoom"), 0.0);
    assert_eq!(number(&properties, "video-pan-x"), 0.0);
    assert_eq!(number(&properties, "panscan"), 1.0);
}

#[test]
fn zoom_respects_anamorphic_and_rotated_video() {
    let display = CinemaDisplay {
        mode: "zoom".into(),
        zoom_percent: 200.0,
        pan_x_percent: 100.0,
        ..CinemaDisplay::default()
    };
    // DVD: 720x576 stored, shown as 1024x576 (16:9).
    let dvd = SourceVideo::from_params(&json!({ "w": 720, "h": 576, "dw": 1024, "dh": 576 }));
    let pan = number(&display_properties(&display, dvd, FULL_HD), "video-pan-x");
    assert!((pan - 0.25).abs() < 1e-3, "pan was {pan}");
    // Portrait phone video: 200% is 1215 px wide, so it does not overflow.
    let phone = SourceVideo::from_params(
        &json!({ "w": 1920, "h": 1080, "dw": 1920, "dh": 1080, "rotate": 90 }),
    );
    let pan = number(&display_properties(&display, phone, FULL_HD), "video-pan-x");
    assert_eq!(pan, 0.0);
}

#[test]
fn subtitles_stay_above_floating_controls() {
    let style = CinemaSubtitleStyle {
        font_family: "Segoe UI".into(),
        font_size: 42.0,
        text_color: "#ffffff".into(),
        background_opacity: 0.4,
        vertical_position: 5.0,
        max_width: 80,
    };
    let position = |inset| number(&subtitle_properties(&style, FULL_HD, inset), "sub-pos");
    assert_eq!(position(0), 95.0);
    assert_eq!(position(108), 90.0);
    assert_eq!(position(20), 95.0, "the user's distance is kept when it is enough");
    // The margin follows the shape of the window (720p reference canvas).
    let margin = |area| value(&subtitle_properties(&style, area, 0), "sub-margin-x");
    assert_eq!(margin(FULL_HD), json!(128));
    assert_eq!(margin(Some((2560.0, 1080.0))), json!(171));
}

#[test]
fn adjustments_belong_to_one_movie_and_are_removed_with_it() {
    let db = Database::open_in_memory().unwrap();
    let first = db.upsert_movie("One", "C:\\one.mkv", None, None, None).unwrap();
    let second = db.upsert_movie("Two", "C:\\two.mkv", None, None, None).unwrap();
    let transform = VideoTransform {
        zoom_percent: 140.0,
        pan_x_percent: -20.0,
        crop_top_percent: 12.8,
        crop_source: Some("auto".into()),
        ..VideoTransform::default()
    };
    db.save_video_transform(first.id, &transform).unwrap();
    assert_eq!(db.get_video_transform(first.id).unwrap(), transform);
    assert_eq!(db.get_video_transform(second.id).unwrap(), VideoTransform::default());

    // With the automatic option off, only the automatic crop is ignored.
    let manual = db.get_video_transform(first.id).unwrap().without_automatic_crop();
    assert_eq!((manual.zoom_percent, manual.crop_top_percent), (140.0, 0.0));

    // Out-of-range values never reach the database.
    let wild = VideoTransform { zoom_percent: 9000.0, crop_left_percent: -4.0, ..transform };
    db.save_video_transform(first.id, &wild).unwrap();
    let stored = db.get_video_transform(first.id).unwrap();
    assert_eq!((stored.zoom_percent, stored.crop_left_percent), (300.0, 0.0));

    db.remove_movie(first.id).unwrap();
    assert_eq!(db.get_video_transform(first.id).unwrap(), VideoTransform::default());
}

fn area(top: i64, bottom: i64) -> Option<VisibleArea> {
    Some(VisibleArea { left: 0, right: 1919, top, bottom })
}

#[test]
fn detection_never_cuts_visible_picture() {
    // Letterboxed 2.39:1 with two dark scenes and one black frame.
    let samples = [
        area(138, 941), area(138, 941), area(300, 700), area(138, 941),
        None, area(140, 941), area(138, 939), area(400, 941),
    ];
    let result = evaluate_samples(&samples, 1920, 1080);
    assert_eq!(result.status, "found");
    assert!((result.crop_top_percent - 12.777).abs() < 0.01);
    assert!((result.crop_bottom_percent - 12.777).abs() < 0.01);
    assert_eq!(result.crop_left_percent, 0.0);

    // Some scenes use the full frame (IMAX style): nothing may be cropped.
    let mixed = [area(138, 941), area(0, 1079), area(138, 941), area(138, 941), area(0, 1079)];
    assert_eq!(evaluate_samples(&mixed, 1920, 1080).status, "none");
    // Only dark scenes: no agreement between samples.
    let dark = [area(200, 700), area(320, 800), area(260, 640), area(410, 900), area(150, 500)];
    assert_eq!(evaluate_samples(&dark, 1920, 1080).status, "uncertain");
    // Nearly everything is black.
    let black = [None, None, None, area(138, 941), None];
    assert_eq!(evaluate_samples(&black, 1920, 1080).status, "uncertain");
}

#[test]
fn reads_cropdetect_output() {
    let line = "[ffmpeg] Parsed_cropdetect_0: x1:240 x2:1679 y1:0 y2:1079 w:1440 h:1080 x:240 y:0 pts:1 t:20.3 limit:24.0 crop=1440:1080:240:0";
    let expected = VisibleArea { left: 240, right: 1679, top: 0, bottom: 1079 };
    assert_eq!(parse_visible_area(line), Some(expected));
    assert_eq!(parse_visible_area("no result"), None);
    let black = "x1:1919 x2:0 y1:1079 y2:0 w:-1904 h:-1072 x:1 y:1 crop=-1904:-1072:1:1";
    assert_eq!(parse_visible_area(black), None);
}

fn make_clip(path: &Path, filter: &str, pixel_format: &str) {
    let mut command = Command::new("ffmpeg");
    hide_console(&mut command);
    let status = command
        .args(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x268:r=12:d=20"])
        .args(["-vf", filter, "-c:v", "libx264", "-preset", "ultrafast"])
        .args(["-pix_fmt", pixel_format])
        .arg(path)
        .stdin(Stdio::null())
        .status()
        .expect("ffmpeg is required for this test");
    assert!(status.success());
}

#[test]
fn detects_borders_in_real_files_without_changing_them() {
    let dir = tempfile::tempdir().unwrap();
    let cases = [
        ("letterbox.mkv", "pad=640:360:0:46:black", "yuv420p", 360, "found"),
        ("letterbox10bit.mkv", "pad=640:360:0:46:black", "yuv420p10le", 360, "found"),
        ("plain.mkv", "null", "yuv420p", 268, "none"),
    ];
    for (name, filter, pixel_format, height, expected) in cases {
        let path = dir.path().join(name);
        make_clip(&path, filter, pixel_format);
        let before = std::fs::read(&path).unwrap();
        let result = detect_black_bars(&mpv_exe(), &path, 20_000, 640, height).unwrap();
        assert_eq!(result.status, expected, "{name}: {result:?}");
        if expected == "found" {
            assert!((result.crop_top_percent - 12.78).abs() < 0.6, "{name}: {result:?}");
            assert!((result.crop_bottom_percent - 12.78).abs() < 0.6, "{name}: {result:?}");
        }
        assert_eq!(std::fs::read(&path).unwrap(), before, "the movie must not change");
    }
}
