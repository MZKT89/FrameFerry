//! Compact WebGL frames and the direct FFmpeg timeline share one video
//! encoder. The audio graph never sees the visual boundaries.
use super::{Fallible, Plan, Segment};
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompositeRange {
    pub start_frame: i64,
    pub end_frame: i64,
}

impl Plan {
    pub(super) fn mixed(&self) -> bool {
        !self.composite_ranges.is_empty()
    }

    pub(super) fn validate_ranges(&self) -> Fallible<()> {
        if !self.mixed() {
            if self.composite && (!self.video.is_empty() || !self.overlays.is_empty()) {
                return Err("整片合成不能同时指定直接剪接画面".into());
            }
            return Ok(());
        }
        if !self.composite
            || self.composite_ranges.len() > 64
            || self.video.len() + self.overlays.len() > 32
        {
            return Err("局部合成超出当前范围".into());
        }
        for [w, h] in self.video.iter().filter_map(|s| s.canvas_size) {
            if w == 0
                || h == 0
                || w > self.width
                || h > self.height
                || (w != self.width && h != self.height)
            {
                return Err("局部合成画面超出画布".into());
            }
        }
        let mut last_end = -1;
        for range in &self.composite_ranges {
            if range.start_frame <= last_end
                || range.end_frame <= range.start_frame
                || range.end_frame > self.frames()
            {
                return Err("局部合成区间越界、重叠或未合并".into());
            }
            last_end = range.end_frame;
        }
        if self.pipe_frames() * 2 > self.frames() {
            return Err("合成区间过于密集，请使用整片合成".into());
        }
        Ok(())
    }

    pub(super) fn pipe_frames(&self) -> i64 {
        if !self.composite {
            0
        } else if !self.mixed() {
            self.frames()
        } else {
            self.composite_ranges
                .iter()
                .map(|r| r.end_frame - r.start_frame)
                .sum()
        }
    }

    pub(super) fn fit_picture(&self, segment: &Segment, matrix: &str) -> String {
        let (width, height) = (self.width, self.height);
        let fit = if let Some([w, h]) = segment.canvas_size.filter(|_| self.mixed()) {
            let x = (width - w).div_ceil(2);
            let y = (height - h).div_ceil(2);
            let scale = format!("scale={w}:{h}:flags=bilinear:out_range=tv");
            let pad = format!("pad={width}:{height}:{x}:{y}:black");
            // 4:2:0 padding rounds offsets down to even coordinates. Keep
            // full chroma through the matrix conversion at odd edges so
            // picture chroma cannot alter the luma of the black border.
            if (w | h | x | y) & 1 != 0 {
                let normalize = crate::color::normalize_full_chroma(matrix);
                return format!("{scale},format=yuv444p,{pad},setsar=1,{normalize},format=yuv420p");
            }
            format!("{scale},{pad}")
        } else {
            format!("scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos:out_range=tv,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black")
        };
        let normalize = crate::color::normalize_video(matrix);
        format!("{fit},setsar=1,format=yuv420p,{normalize}")
    }

    pub(super) fn interleave(&self, filters: &mut Vec<String>) {
        // Keep the original clip seek points, including fractional changes of
        // output cadence. Drop the underlying pictures at the final frame grid.
        let mut skip = Vec::new();
        let mut offset = String::from("N");
        let mut previous = 0;
        let mut sent = 0;
        for r in &self.composite_ranges {
            skip.push(format!("between(n,{},{})", r.start_frame, r.end_frame - 1));
            let gap = r.start_frame - previous;
            if gap > 0 {
                offset.push_str(&format!("+{gap}*gte(N,{sent})"));
            }
            sent += r.end_frame - r.start_frame;
            previous = r.end_frame;
        }
        filters.push(format!("[direct]select='not({})'[kept]", skip.join("+")));
        filters.push(format!("[patches]setpts='{offset}'[timed]"));
        // interleave compares timestamps in microseconds. Restore the exact
        // CFR time base before the sole H.264 encoder consumes the result.
        filters.push(format!(
            "[kept][timed]interleave=n=2:duration=longest,settb=1/{},setpts=N[outv]",
            self.fps
        ));
    }
}
