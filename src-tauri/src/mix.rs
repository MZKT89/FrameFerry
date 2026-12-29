//! Compile typed, bounded volume automation to sample-clock expressions.
//! The clip clock continues through a range export and cuts inside a fade.
use crate::engine::{Fallible, T};
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ease {
    Linear,
    Hold,
    In,
    Out,
    Smooth,
}
#[derive(Clone, Debug, Deserialize)]
pub struct Key {
    at: i64,
    value: f64,
    ease: Ease,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mix {
    gain: f64,
    keys: Vec<Key>,
    length: i64,
    offset: i64,
    fade_in: i64,
    fade_out: i64,
    fade_in_offset: i64,
    fade_out_offset: i64,
}

impl Mix {
    pub(crate) fn static_gain(&self) -> Option<f64> {
        (self.fade_in == 0 && self.fade_out == 0 && self.keys.is_empty()).then_some(self.gain)
    }

    pub fn validate(&self, duration: i64) -> Fallible<()> {
        let cap = 360000 * T;
        let gain = |v: f64| (-60.0..=18.0).contains(&v);
        if !gain(self.gain)
            || self.keys.len() > 10000
            || ![
                self.length,
                self.offset,
                self.fade_in,
                self.fade_out,
                self.fade_in_offset,
                self.fade_out_offset,
            ]
            .iter()
            .all(|t| (0..=cap).contains(t))
            || self.length - self.offset < duration
            || self
                .keys
                .iter()
                .any(|k| !(-cap..=cap).contains(&k.at) || !gain(k.value))
            || self.keys.windows(2).any(|w| w[1].at <= w[0].at)
        {
            return Err("音量关键帧、淡入淡出或区间无效".into());
        }
        Ok(())
    }
    pub fn filter(&self, duration: i64) -> Fallible<String> {
        self.validate(duration)?;
        let t = format!("(n*5+{})", self.offset);
        let ramp_in = self.fade_in > self.offset + self.fade_in_offset;
        let ramp_out = self.fade_out > self.length - self.offset - duration + self.fade_out_offset;
        if self.keys.len() < 2 && !ramp_in && !ramp_out {
            let db = self.keys.first().map_or(self.gain, |k| k.value);
            let amp = if db <= -60. {
                0.
            } else {
                10_f64.powf(db / 20.)
            };
            return Ok(format!(",volume={amp:.10}"));
        }
        let keys = &self.keys;
        let db = if keys.is_empty() {
            format!("{:.8}", self.gain)
        } else if keys.len() == 1 {
            format!("{:.8}", keys[0].value)
        } else {
            let lo = keys
                .partition_point(|k| k.at <= self.offset)
                .saturating_sub(1);
            let hi = keys
                .partition_point(|k| k.at < self.offset + duration)
                .min(keys.len() - 1);
            curve(&keys[lo..=hi], &t)
        };
        let mut amp = format!("if(lte(st(0,{db}),-60),0,pow(10,ld(0)/20))");
        if ramp_in {
            amp.push_str(&format!(
                "*clip(({t}+{})/{},0,1)",
                self.fade_in_offset, self.fade_in
            ));
        }
        if ramp_out {
            amp.push_str(&format!(
                "*clip(({}-{t})/{},0,1)",
                self.length + self.fade_out_offset,
                self.fade_out
            ));
        }
        Ok(format!(",aeval='val(ch)*{amp}':c=same"))
    }
}
fn curve(keys: &[Key], t: &str) -> String {
    if keys.len() == 1 {
        return format!("{:.8}", keys[0].value);
    }
    if keys.len() > 2 {
        let mid = keys.len() / 2;
        return format!(
            "if(lt({t},{}),{},{})",
            keys[mid].at,
            curve(&keys[..=mid], t),
            curve(&keys[mid..], t)
        );
    }
    let (k, r) = (&keys[0], &keys[1]);
    if k.value == r.value {
        return format!("{:.8}", k.value);
    }
    let x = format!("clip(({t}-({}))/{},0,1)", k.at, r.at - k.at);
    let f = match k.ease {
        Ease::Linear => x,
        Ease::Hold => format!("gte({t},{})", r.at),
        Ease::In => format!("pow({x},2)"),
        Ease::Out => format!("(1-pow(1-{x},2))"),
        Ease::Smooth => format!("(pow({x},2)*(3-2*{x}))"),
    };
    format!("({:.8}+({:.8})*{f})", k.value, r.value - k.value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_automation() {
        let mut m = Mix {
            gain: 0.,
            keys: vec![],
            length: T * 4,
            offset: T,
            fade_in: 2 * T,
            fade_out: T,
            fade_in_offset: 0,
            fade_out_offset: 0,
        };
        let f = m.filter(T).unwrap();
        assert!(f.contains("n*5+240000") && f.contains("/480000,0,1)"));
        assert!(m.filter(T * 4).is_err());
        m.keys.push(Key {
            at: T,
            value: 1.,
            ease: Ease::Out,
        });
        m.keys.push(Key {
            at: T,
            value: 3.,
            ease: Ease::In,
        });
        assert!(m.filter(5).is_err());
        m.keys[1].at = 2 * T;
        assert!(m.filter(5).is_ok());
        m.keys[0].value = f64::NAN;
        assert!(m.filter(5).is_err());
    }
}
