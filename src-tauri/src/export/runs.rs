//! Consecutive forward cuts from a single take can share a decoder. Select
//! exact output frames or whole PCM blocks and rebuild contiguous timestamps.
//! Never concatenate file names, user text or arbitrary expressions here.
use super::{Segment, T};

pub(super) struct Run<'a> {
    pub first: &'a Segment,
    pub duration: i64,
    pub input: i64,
    pub select: Option<String>,
    pub unit: i64,
}

fn fixed_gain(clip: &Segment) -> Option<f64> {
    clip.mix.as_ref().map_or(Some(0.), |m| m.static_gain())
}

fn can_join(first: &Segment, prev: &Segment, next: &Segment, grid: i64) -> bool {
    let gap = next.source_in - prev.source_in - prev.duration;
    next.source == first.source
        && next.canvas_size == first.canvas_size
        && next.tempo.is_none()
        && next.start == prev.start + prev.duration
        && next.duration % grid == 0
        && (0..=30 * T).contains(&gap)
        && gap % grid == 0
        && fixed_gain(first) == fixed_gain(next)
}

// A flat sum of thousands of between() calls hits the expression parser's
// recursion limit. A balanced decision tree only visits the chosen branch.
fn expression(parts: &[Segment], base: i64, grid: i64, out: &mut String) {
    use std::fmt::Write;
    let mid = parts.len() / 2;
    let at = (parts[mid].source_in - base) / grid;
    if parts.len() == 1 {
        let end = at + parts[0].duration / grid - 1;
        write!(out, "between(n,{at},{end})").unwrap();
    } else {
        write!(out, "if(lt(n,{at}),").unwrap();
        expression(&parts[..mid], base, grid, out);
        out.push(',');
        expression(&parts[mid..], base, grid, out);
        out.push(')');
    }
}

pub(super) fn runs(clips: &[Segment], fps: i64, visual: bool) -> Vec<Run<'_>> {
    // 600 divides 48 kHz exactly and covers 24, 25, 30 and 60 fps even
    // when the export frame rate differs from the timeline frame rate.
    let frame = T / fps;
    let grid = if visual { frame } else { T / 600 };
    let mut result = Vec::new();
    let mut i = 0;
    while i < clips.len() {
        let first = &clips[i];
        let mut end = i + 1;
        if first.tempo.is_none()
            && fixed_gain(first).is_some()
            && first.duration % grid == 0
            && first.start % grid == 0
            && first.source_in % 5 == 0
        {
            while end < clips.len() && can_join(first, &clips[end - 1], &clips[end], grid) {
                end += 1;
            }
        }
        let last = &clips[end - 1];
        let input = last.source_in + last.duration - first.source_in;
        let duration = last.start + last.duration - first.start;
        // Sparse takes favor independent input seeks. Preserve the old path
        // for short edits, tempo changes, animated volume or different sources.
        if end - i >= 8 && input <= 8 * duration {
            let group = &clips[i..end];
            let unit = if group
                .iter()
                .all(|c| (c.source_in - first.source_in) % frame == 0 && c.duration % frame == 0)
            {
                frame
            } else {
                grid
            };
            let mut select = String::new();
            expression(group, first.source_in, unit, &mut select);
            result.push(Run {
                first,
                input,
                duration,
                select: Some(select),
                unit,
            });
        } else {
            for first in &clips[i..end] {
                result.push(Run {
                    first,
                    input: first.duration,
                    duration: first.duration,
                    select: None,
                    unit: grid,
                });
            }
        }
        i = end;
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;

    fn clips(fps: i64, count: i64) -> Vec<Segment> {
        let frame = T / fps;
        (0..count)
            .map(|i| Segment {
                source: 0,
                source_in: T + 10 * frame * i,
                start: 3 * T + 6 * frame * i,
                duration: 6 * frame,
                canvas_size: None,
                tempo: None,
                mix: None,
            })
            .collect()
    }

    #[test]
    fn sparse_and_discontinuous_cuts_stay_separate() {
        let base = clips(30, 8);
        assert_eq!(runs(&base[..7], 30, true).len(), 7);
        for change in 0..8 {
            let mut parts = base.clone();
            let mid = &mut parts[4];
            match change {
                0 => mid.source = 1,
                1 => mid.source_in += 5,
                2 => mid.start += T,
                3 => mid.source_in = T,
                4 => mid.canvas_size=Some([60,40]),
                5 => mid.tempo=Some(serde_json::from_str(r#"{"speed":[1,1],"input":48000,"reverse":true,"preservePitch":true}"#).unwrap()),
                6 => mid.mix=Some(serde_json::from_str(r#"{"gain":0,"keys":[],"length":48000,"offset":0,"fadeIn":200,"fadeOut":0,"fadeInOffset":0,"fadeOutOffset":0}"#).unwrap()),
                _ => for (i, c) in parts.iter_mut().enumerate() {c.source_in += i as i64 * 10 * T;},
            }
            for visual in [true, false] {
                assert_eq!(
                    runs(&parts, 30, visual).len(),
                    8,
                    "unexpected join {change}"
                );
            }
        }
    }

    #[test]
    fn joins_have_an_integer_source_clock_and_a_separate_output_clock() {
        for fps in [24, 25, 30, 60] {
            let clips = clips(fps, 5001);
            for visual in [true, false] {
                let plan = runs(&clips, fps, visual);
                assert_eq!(plan.len(), 1);
                let join = &plan[0];
                assert_eq!(join.unit, T / fps);
                assert_eq!(join.input, (5000 * 10 + 6) * T / fps);
                assert_eq!(join.duration, 5001 * 6 * T / fps);
                let expr = join.select.as_ref().unwrap();
                assert_eq!(expr.matches("between(n,").count(), 5001);
                assert!(expr.contains("between(n,0,5)") && expr.contains("between(n,50000,50005)"));
            }
        }
        let mixed = clips(25, 8);
        assert_eq!(runs(&mixed, 30, true).len(), 8);
        assert_eq!(runs(&mixed, 30, false)[0].unit, T / 600);
    }
}
