//! SDR conversion shared by direct timeline encoding and preview copies.
// Normalize each input before concat/overlay. A single H.264 stream has one
// matrix and range, even when its source clips carry different metadata.
pub const TAG_SDR: &str =
    "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";
pub fn normalize_video(matrix: &str) -> String {
    normalize(matrix, "yuv420p")
}
pub fn normalize_full_chroma(matrix: &str) -> String {
    normalize(matrix, "yuv444p")
}
fn normalize(matrix: &str, format: &str) -> String {
    // The preceding scale filter has normalized full-range inputs to TV range. Convert
    // YUV directly to avoid clipping and quantization via intermediate RGB.
    let space = match matrix {
        "bt709" => return TAG_SDR.to_owned(),
        "smpte240m" => "smpte240m",
        "bt2020nc" => "bt2020nc",
        "fcc" => "fcc",
        // Match the paused FFmpeg viewer's default for untagged SD and HD.
        _ => "bt470bg",
    };
    format!("colorspace=all=bt709:fast=1:ispace={space}:iprimaries=bt709:itrc=bt709:irange=tv:range=tv:format={format}")
}
pub const SDR_ARGS: &[&str] = &[
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-color_range",
    "tv",
];
