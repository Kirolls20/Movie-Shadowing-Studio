//! Video display geometry for Cinema Mode.
//!
//! Pure calculations: they turn the user's display choice, the source video
//! size and the size of MPV's rendering area into MPV property values. Nothing
//! here talks to MPV, so every rule can be tested without a player.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const MAX_CROP_PERCENT: f64 = 30.0;

fn clean(value: f64, fallback: f64, min: f64, max: f64) -> f64 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    }
}

/// Zoom, position and crop saved for one movie.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoTransform {
    /// Zoom magnification in percent (100 - 300), used by Zoom mode.
    pub zoom_percent: f64,
    /// Horizontal and vertical position in percent (-100 - 100), Zoom mode.
    pub pan_x_percent: f64,
    pub pan_y_percent: f64,
    /// Crop of black borders encoded in the video (0 - 30 percent per edge).
    pub crop_top_percent: f64,
    pub crop_bottom_percent: f64,
    pub crop_left_percent: f64,
    pub crop_right_percent: f64,
    /// `None`: never decided, "auto": border detection, "manual": the user.
    pub crop_source: Option<String>,
}

impl Default for VideoTransform {
    fn default() -> Self {
        Self {
            zoom_percent: 100.0,
            pan_x_percent: 0.0,
            pan_y_percent: 0.0,
            crop_top_percent: 0.0,
            crop_bottom_percent: 0.0,
            crop_left_percent: 0.0,
            crop_right_percent: 0.0,
            crop_source: None,
        }
    }
}

impl VideoTransform {
    pub fn normalized(self) -> Self {
        let crop = |value| clean(value, 0.0, 0.0, MAX_CROP_PERCENT);
        Self {
            zoom_percent: clean(self.zoom_percent, 100.0, 100.0, 300.0),
            pan_x_percent: clean(self.pan_x_percent, 0.0, -100.0, 100.0),
            pan_y_percent: clean(self.pan_y_percent, 0.0, -100.0, 100.0),
            crop_top_percent: crop(self.crop_top_percent),
            crop_bottom_percent: crop(self.crop_bottom_percent),
            crop_left_percent: crop(self.crop_left_percent),
            crop_right_percent: crop(self.crop_right_percent),
            crop_source: self
                .crop_source
                .filter(|source| source == "auto" || source == "manual"),
        }
    }

    /// Drops a crop set by border detection, for when that option is off.
    pub fn without_automatic_crop(self) -> Self {
        if self.crop_source.as_deref() != Some("auto") {
            return self;
        }
        Self {
            zoom_percent: self.zoom_percent,
            pan_x_percent: self.pan_x_percent,
            pan_y_percent: self.pan_y_percent,
            ..Self::default()
        }
    }

    pub fn to_display(&self, mode: &str) -> CinemaDisplay {
        CinemaDisplay {
            mode: mode.to_string(),
            zoom_percent: self.zoom_percent,
            pan_x_percent: self.pan_x_percent,
            pan_y_percent: self.pan_y_percent,
            crop_top_percent: self.crop_top_percent,
            crop_bottom_percent: self.crop_bottom_percent,
            crop_left_percent: self.crop_left_percent,
            crop_right_percent: self.crop_right_percent,
        }
    }
}

/// The complete display choice sent to the player.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CinemaDisplay {
    /// "fit" (complete original frame), "fill" (crop to fill), "stretch"
    /// (non-uniform fill) or "zoom" (magnify with aspect ratio kept).
    pub mode: String,
    pub zoom_percent: f64,
    pub pan_x_percent: f64,
    pub pan_y_percent: f64,
    pub crop_top_percent: f64,
    pub crop_bottom_percent: f64,
    pub crop_left_percent: f64,
    pub crop_right_percent: f64,
}

impl Default for CinemaDisplay {
    fn default() -> Self {
        VideoTransform::default().to_display("fit")
    }
}

impl CinemaDisplay {
    /// Clamps values so bad input cannot reach MPV.
    pub fn normalized(self) -> Self {
        let mode = match self.mode.trim() {
            mode @ ("fill" | "stretch" | "zoom") => mode,
            _ => "fit",
        }
        .to_string();
        VideoTransform {
            zoom_percent: self.zoom_percent,
            pan_x_percent: self.pan_x_percent,
            pan_y_percent: self.pan_y_percent,
            crop_top_percent: self.crop_top_percent,
            crop_bottom_percent: self.crop_bottom_percent,
            crop_left_percent: self.crop_left_percent,
            crop_right_percent: self.crop_right_percent,
            crop_source: None,
        }
        .normalized()
        .to_display(&mode)
    }
}

/// Style preferences for cinema subtitles drawn by MPV over the video.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaSubtitleStyle {
    pub font_family: String,
    pub font_size: f64,
    pub text_color: String,
    pub background_opacity: f64,
    /// Distance of the subtitle baseline from the bottom of the picture, in percent.
    pub vertical_position: f64,
    /// Maximum subtitle width as a percentage of the video width (40 - 100).
    pub max_width: u32,
}

/// Original video size from MPV `video-params` (independent of any crop).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SourceVideo {
    pub width: i64,
    pub height: i64,
    /// Width of one stored pixel relative to its height (anamorphic video).
    pub pixel_aspect: f64,
    /// The picture is shown rotated by 90 or 270 degrees.
    pub sideways: bool,
}

impl SourceVideo {
    pub fn from_params(params: &Value) -> Option<Self> {
        let size = |key: &str| params.get(key).and_then(Value::as_i64).filter(|v| *v > 0);
        let (width, height) = (size("w")?, size("h")?);
        let pixel_aspect = match (size("dw"), size("dh")) {
            (Some(dw), Some(dh)) => {
                (dw as f64 / dh as f64) / (width as f64 / height as f64)
            }
            _ => 1.0,
        };
        let rotate = params.get("rotate").and_then(Value::as_i64).unwrap_or(0);
        Some(Self {
            width,
            height,
            pixel_aspect,
            sideways: rotate.rem_euclid(180) == 90,
        })
    }
}

/// Size of MPV's rendering area in pixels, `None` when it has no window.
pub type RenderArea = Option<(f64, f64)>;

pub type MpvProperties = Vec<(&'static str, Value)>;

struct CropRect {
    x: i64,
    y: i64,
    width: i64,
    height: i64,
}

fn crop_rect(display: &CinemaDisplay, source: &SourceVideo) -> Option<CropRect> {
    let edge = |size: i64, percent: f64| (size as f64 * percent / 100.0).round() as i64;
    let (left, right) = (
        edge(source.width, display.crop_left_percent),
        edge(source.width, display.crop_right_percent),
    );
    let (top, bottom) = (
        edge(source.height, display.crop_top_percent),
        edge(source.height, display.crop_bottom_percent),
    );
    let rect = CropRect {
        x: left,
        y: top,
        width: source.width - left - right,
        height: source.height - top - bottom,
    };
    (left + right + top + bottom > 0 && rect.width >= 16 && rect.height >= 16).then_some(rect)
}

/// MPV properties for a display choice.
///
/// - Fit: keep the aspect ratio, show the complete frame.
/// - Fill: keep the aspect ratio, `panscan=1` crops only the overflow.
/// - Stretch: `keepaspect=no`.
/// - Zoom: `video-zoom` is a base-2 exponent; positions are limited to the real
///   overflow, so the picture cannot be pushed off the screen.
///
/// A crop needs the source size; without it (no file loaded yet) the crop is
/// cleared, which also stops one movie's crop from showing on the next one.
pub fn display_properties(
    display: &CinemaDisplay,
    source: Option<SourceVideo>,
    area: RenderArea,
) -> MpvProperties {
    let display = display.clone().normalized();
    let crop = source.as_ref().and_then(|source| crop_rect(&display, source));
    let crop_value = crop.as_ref().map_or(String::new(), |rect| {
        format!("{}x{}+{}+{}", rect.width, rect.height, rect.x, rect.y)
    });

    let zoom = display.mode == "zoom";
    let factor = if zoom { display.zoom_percent / 100.0 } else { 1.0 };
    let (mut pan_x, mut pan_y) = if zoom {
        (display.pan_x_percent / 100.0, display.pan_y_percent / 100.0)
    } else {
        (0.0, 0.0)
    };
    if let (true, Some(source), Some((area_w, area_h))) = (zoom, source, area) {
        let (width, height) = crop
            .as_ref()
            .map_or((source.width, source.height), |rect| (rect.width, rect.height));
        let mut aspect = width as f64 * source.pixel_aspect / height as f64;
        if source.sideways {
            aspect = 1.0 / aspect;
        }
        let (base_w, base_h) = if area_w / area_h >= aspect {
            (area_h * aspect, area_h)
        } else {
            (area_w, area_w / aspect)
        };
        // MPV pan offsets are fractions of the scaled picture.
        let limit = |scaled: f64, area: f64| ((scaled - area) / 2.0).max(0.0) / scaled;
        pan_x *= limit(base_w * factor, area_w);
        pan_y *= limit(base_h * factor, area_h);
    }

    vec![
        ("video-crop", json!(crop_value)),
        ("keepaspect", json!(display.mode != "stretch")),
        ("panscan", json!(if display.mode == "fill" { 1.0 } else { 0.0 })),
        ("video-zoom", json!(factor.log2())),
        ("video-pan-x", json!(pan_x)),
        ("video-pan-y", json!(pan_y)),
        ("video-align-x", json!(0.0)),
        ("video-align-y", json!(0.0)),
    ]
}

/// Returns a six digit upper-case RGB hex string from `#rgb` or `#rrggbb`.
fn normalize_mpv_hex(value: &str) -> Option<String> {
    let raw = value.trim().trim_start_matches('#').to_ascii_uppercase();
    let hex = if raw.len() == 3 {
        raw.chars().flat_map(|c| [c, c]).collect::<String>()
    } else {
        raw
    };
    (hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit())).then_some(hex)
}

/// MPV properties for cinema subtitles. Subtitles are drawn on MPV's own
/// layer relative to the rendering area, so fill, zoom and crop never cut them.
///
/// `bottom_inset` is the height in pixels covered by the floating controls:
/// subtitles move up just enough to stay above them.
pub fn subtitle_properties(
    style: &CinemaSubtitleStyle,
    area: RenderArea,
    bottom_inset: i32,
) -> MpvProperties {
    let (area_w, area_h) = area.unwrap_or((1280.0, 720.0));
    let font_family: String = style
        .font_family
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | ',' | '\''))
        .take(80)
        .collect();
    let font_family = match font_family.trim() {
        "" => "Segoe UI".to_string(),
        name => name.to_string(),
    };
    let rgb = normalize_mpv_hex(&style.text_color).unwrap_or_else(|| "F4F1EA".to_string());
    let opacity = clean(style.background_opacity, 0.45, 0.0, 1.0);
    let alpha = (opacity * 255.0).round() as u8;
    let vertical = clean(style.vertical_position, 8.0, 0.0, 80.0);
    let covered = (bottom_inset.max(0) as f64 / area_h * 100.0).min(80.0);
    // MPV sizes subtitles on a 720p reference canvas, so the margin that gives
    // the chosen maximum width is scaled the same way.
    let max_width = style.max_width.clamp(40, 100) as f64;
    let margin = (area_w * (100.0 - max_width) / 200.0 * (720.0 / area_h)).round() as i64;
    let border_style = if opacity > 0.05 {
        "background-box"
    } else {
        "outline-and-shadow"
    };
    vec![
        ("sub-font", json!(font_family)),
        ("sub-font-size", json!(clean(style.font_size, 42.0, 20.0, 100.0))),
        // MPV color syntax is #AARRGGBB.
        ("sub-color", json!(format!("#FF{rgb}"))),
        ("sub-border-style", json!(border_style)),
        ("sub-back-color", json!(format!("#{alpha:02X}000000"))),
        ("sub-outline-size", json!(2.0)),
        ("sub-outline-color", json!("#CC000000")),
        ("sub-shadow-offset", json!(1.5)),
        ("sub-pos", json!(100.0 - vertical.max(covered))),
        ("sub-margin-x", json!(margin.clamp(0, 2000))),
        ("sub-use-margins", json!(true)),
        ("sub-ass-override", json!("force")),
        ("sub-ass-force-margins", json!(true)),
    ]
}
