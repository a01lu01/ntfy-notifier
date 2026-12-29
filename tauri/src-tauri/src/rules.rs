use crate::otp::{extract_after_keyword, extract_digit_run, KEYWORD_WINDOW};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

pub const MAX_RULES_COUNT: usize = 100;
pub const MAX_RULE_ID_BYTES: usize = 128;
pub const MAX_RULE_NAME_BYTES: usize = 256;
pub const MAX_KEYWORDS_PER_RULE: usize = 50;
pub const MAX_KEYWORD_BYTES: usize = 128;
pub const MIN_OTP_LENGTH: i64 = 1;
pub const MAX_OTP_LENGTH: i64 = 20;
pub const MAX_RULES_JSON_BYTES: usize = 64 * 1024;
const TEMP_CREATE_ATTEMPTS: usize = 32;

static RULES_LOCK: Mutex<()> = Mutex::new(());
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Rule {
    pub id: String,
    pub name: String,
    pub keywords: Vec<String>,
    pub min_length: i64,
    pub max_length: i64,
    pub match_mode: String,
    pub enabled: bool,
}

impl Default for Rule {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            keywords: Vec::new(),
            min_length: 4,
            max_length: 8,
            match_mode: "both".to_string(),
            enabled: true,
        }
    }
}

pub fn default_rules() -> Vec<Rule> {
    vec![Rule {
        id: "default".to_string(),
        name: "默认规则".to_string(),
        keywords: vec![
            "验证码".to_string(),
            "动态码".to_string(),
            "校验码".to_string(),
            "安全码".to_string(),
            "一次性密码".to_string(),
            "OTP".to_string(),
        ],
        min_length: 4,
        max_length: 8,
        match_mode: "both".to_string(),
        enabled: true,
    }]
}

fn rules_path() -> PathBuf {
    crate::appdata::resolve().join("rules.json")
}

pub fn load() -> Vec<Rule> {
    let _guard = RULES_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    load_locked()
}

fn load_locked() -> Vec<Rule> {
    let path = rules_path();
    let raw = match read_bounded(&path) {
        Ok(Some(raw)) => raw,
        Ok(None) => {
            let rules = default_rules();
            let _ = write_rules(&path, &rules);
            return rules;
        }
        Err(()) => return backup_and_reset(&path),
    };
    let parsed: Vec<Rule> = match serde_json::from_slice(&raw) {
        Ok(v) => v,
        Err(_) => return backup_and_reset(&path),
    };
    parsed
        .into_iter()
        .take(MAX_RULES_COUNT)
        .map(sanitize_rule)
        .collect()
}

fn read_bounded(path: &Path) -> Result<Option<Vec<u8>>, ()> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    let mut raw = Vec::with_capacity(MAX_RULES_JSON_BYTES.min(4 * 1024));
    file.take((MAX_RULES_JSON_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|_| ())?;
    if raw.len() > MAX_RULES_JSON_BYTES {
        return Err(());
    }
    Ok(Some(raw))
}

fn backup_and_reset(path: &Path) -> Vec<Rule> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let backup = path.with_file_name(format!("rules.json.corrupt-{stamp}"));
    let _ = fs::rename(path, &backup);
    let rules = default_rules();
    let _ = write_rules(path, &rules);
    rules
}

fn sanitize_rule(mut rule: Rule) -> Rule {
    rule.min_length = rule.min_length.clamp(MIN_OTP_LENGTH, MAX_OTP_LENGTH);
    rule.max_length = rule.max_length.clamp(rule.min_length, MAX_OTP_LENGTH);
    if !matches!(
        rule.match_mode.as_str(),
        "keyword_only" | "whole_text" | "both"
    ) {
        rule.match_mode = "both".to_string();
    }
    rule
}

pub fn validate_rules(rules: &[Rule]) -> Result<(), String> {
    if rules.len() > MAX_RULES_COUNT {
        return Err(format!("规则数量超过上限（最多 {MAX_RULES_COUNT} 条）"));
    }

    let mut seen_ids = HashSet::with_capacity(rules.len());
    for (index, rule) in rules.iter().enumerate() {
        let ordinal = index + 1;
        if rule.id.trim().is_empty() || rule.id.len() > MAX_RULE_ID_BYTES || rule.id.contains('\0')
        {
            return Err(format!("第 {ordinal} 条规则 ID 无效"));
        }
        if !seen_ids.insert(rule.id.as_str()) {
            return Err(format!("第 {ordinal} 条规则 ID 重复"));
        }
        if rule.name.trim().is_empty()
            || rule.name.len() > MAX_RULE_NAME_BYTES
            || rule.name.contains('\0')
        {
            return Err(format!(
                "第 {ordinal} 条规则名称无效（不能为空且最多 {MAX_RULE_NAME_BYTES} 字节）"
            ));
        }
        if rule.keywords.is_empty() || rule.keywords.len() > MAX_KEYWORDS_PER_RULE {
            return Err(format!(
                "第 {ordinal} 条规则关键词数量无效（需为 1 到 {MAX_KEYWORDS_PER_RULE} 个）"
            ));
        }
        for keyword in &rule.keywords {
            if keyword.trim().is_empty()
                || keyword.len() > MAX_KEYWORD_BYTES
                || keyword.contains('\0')
            {
                return Err(format!(
                    "第 {ordinal} 条规则包含无效关键词（不能为空且最多 {MAX_KEYWORD_BYTES} 字节）"
                ));
            }
        }
        if rule.min_length < MIN_OTP_LENGTH
            || rule.max_length > MAX_OTP_LENGTH
            || rule.min_length > rule.max_length
        {
            return Err(format!(
                "第 {ordinal} 条规则数字位数范围无效（需在 {MIN_OTP_LENGTH}-{MAX_OTP_LENGTH} 之间且最小位数不大于最大位数）"
            ));
        }
        if !matches!(
            rule.match_mode.as_str(),
            "keyword_only" | "whole_text" | "both"
        ) {
            return Err(format!("第 {ordinal} 条规则匹配模式无效"));
        }
    }
    Ok(())
}

pub fn save(rules: &[Rule]) -> Result<(), String> {
    let _guard = RULES_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    validate_rules(rules)?;
    write_rules(&rules_path(), rules)
}

fn write_rules(path: &Path, rules: &[Rule]) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(rules).map_err(|e| e.to_string())?;
    if json.len() > MAX_RULES_JSON_BYTES {
        return Err(format!(
            "规则配置超过大小限制（最多 {MAX_RULES_JSON_BYTES} 字节）"
        ));
    }
    let parent = path
        .parent()
        .ok_or_else(|| "规则文件路径缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let file_name = path
        .file_name()
        .ok_or_else(|| "规则文件路径缺少文件名".to_string())?;
    let (temp_path, mut temp_file) = create_unique_temp(parent, file_name)?;

    let result = (|| {
        temp_file.write_all(&json).map_err(|e| e.to_string())?;
        temp_file.flush().map_err(|e| e.to_string())?;
        temp_file.sync_all().map_err(|e| e.to_string())?;
        drop(temp_file);
        atomic_replace(&temp_path, path)?;
        sync_parent_best_effort(path);
        Ok(())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

fn create_unique_temp(parent: &Path, file_name: &OsStr) -> Result<(PathBuf, File), String> {
    for _ in 0..TEMP_CREATE_ATTEMPTS {
        let sequence = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let mut temp_name = OsString::from(file_name);
        temp_name.push(format!(".tmp-{}-{sequence}", std::process::id()));
        let temp_path = parent.join(temp_name);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
        {
            Ok(file) => return Ok((temp_path, file)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("无法创建唯一的规则临时文件".to_string())
}

#[cfg(not(windows))]
fn atomic_replace(temp_path: &Path, target: &Path) -> Result<(), String> {
    fs::rename(temp_path, target).map_err(|error| error.to_string())
}

#[cfg(windows)]
fn atomic_replace(temp_path: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use winapi::um::winbase::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};

    let source: Vec<u16> = temp_path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let destination: Vec<u16> = target
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

#[cfg(unix)]
fn sync_parent_best_effort(path: &Path) {
    if let Some(parent) = path.parent() {
        if let Err(error) = File::open(parent).and_then(|directory| directory.sync_all()) {
            eprintln!("failed to sync rules directory: {error}");
        }
    }
}

#[cfg(not(unix))]
fn sync_parent_best_effort(_path: &Path) {}

#[cfg_attr(not(any(target_os = "windows", mobile, test)), allow(dead_code))]
pub fn match_rule(text: &str, rule: &Rule) -> Option<String> {
    let min = rule.min_length.max(1) as usize;
    let max = rule.max_length.max(rule.min_length) as usize;
    match rule.match_mode.as_str() {
        "keyword_only" => extract_after_keyword(text, &rule.keywords, min, max, KEYWORD_WINDOW),
        "whole_text" => extract_digit_run(text, min, max),
        _ => extract_after_keyword(text, &rule.keywords, min, max, KEYWORD_WINDOW)
            .or_else(|| extract_digit_run(text, min, max)),
    }
}

#[cfg_attr(not(any(target_os = "windows", mobile, test)), allow(dead_code))]
pub fn find_otp(text: &str, rules: &[Rule]) -> Option<String> {
    for rule in rules {
        if !rule.enabled {
            continue;
        }
        if let Some(otp) = match_rule(text, rule) {
            return Some(otp);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::MutexGuard;

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn unique_env() -> MutexGuard<'static, ()> {
        let guard = crate::appdata::test_lock().lock().unwrap();
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir =
            std::env::temp_dir().join(format!("ntfy-test-rules-{}-{}", std::process::id(), n));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        crate::appdata::set(dir);
        guard
    }

    fn rule(
        id: &str,
        name: &str,
        keywords: &[&str],
        min_len: i64,
        max_len: i64,
        mode: &str,
        enabled: bool,
    ) -> Rule {
        Rule {
            id: id.to_string(),
            name: name.to_string(),
            keywords: keywords.iter().map(|s| s.to_string()).collect(),
            min_length: min_len,
            max_length: max_len,
            match_mode: mode.to_string(),
            enabled,
        }
    }

    #[test]
    fn default_rules_shape() {
        let rules = default_rules();
        assert_eq!(rules.len(), 1);
        assert!(rules[0].enabled);
        assert_eq!(rules[0].match_mode, "both");
        assert!(rules[0].keywords.contains(&"验证码".to_string()));
    }

    #[test]
    fn load_creates_default_rules_when_missing() {
        let _guard = unique_env();
        let rules = load();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].name, "默认规则");
    }

    #[test]
    fn save_load_roundtrip() {
        let _guard = unique_env();
        let custom = vec![rule("a", "规则A", &["A码"], 4, 8, "both", false)];
        save(&custom).unwrap();
        let loaded = load();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "a");
        assert!(!loaded[0].enabled);
        assert_eq!(loaded[0].keywords, vec!["A码".to_string()]);
    }

    #[test]
    fn load_recovers_from_corrupt_file() {
        let _guard = unique_env();
        std::fs::create_dir_all(rules_path().parent().unwrap()).unwrap();
        std::fs::write(rules_path(), "not json").unwrap();
        let rules = load();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].name, "默认规则");
    }

    #[test]
    fn find_otp_uses_default_keywords() {
        let _guard = unique_env();
        assert_eq!(
            find_otp("您的验证码是123456", &load()).as_deref(),
            Some("123456")
        );
    }

    #[test]
    fn find_otp_first_enabled_match_wins_by_order() {
        let _guard = unique_env();
        let a = rule("a", "A", &["A码"], 4, 8, "both", true);
        let b = rule("b", "B", &["B码"], 4, 8, "both", true);
        let text = "A码1234 B码567890";
        assert_eq!(
            find_otp(text, &[a.clone(), b.clone()]).as_deref(),
            Some("1234")
        );
        assert_eq!(find_otp(text, &[b, a]).as_deref(), Some("567890"));
    }

    #[test]
    fn find_otp_skips_disabled_rules() {
        let _guard = unique_env();
        let disabled = rule("d", "D", &["A码"], 4, 8, "both", false);
        assert_eq!(find_otp("A码1234", &[disabled]), None);
    }

    #[test]
    fn match_rule_keyword_only_does_not_fallback() {
        let _guard = unique_env();
        let r = rule("k", "K", &["验证码"], 4, 8, "keyword_only", true);
        assert_eq!(match_rule("123456", &r), None);
        assert_eq!(match_rule("验证码123456", &r).as_deref(), Some("123456"));
    }

    #[test]
    fn match_rule_whole_text_ignores_keywords() {
        let _guard = unique_env();
        let r = rule("w", "W", &["验证码"], 4, 8, "whole_text", true);
        assert_eq!(match_rule("123456", &r).as_deref(), Some("123456"));
    }

    #[test]
    fn match_rule_both_falls_back_to_whole_text() {
        let _guard = unique_env();
        let r = rule("b", "B", &["验证码"], 4, 8, "both", true);
        assert_eq!(match_rule("123456", &r).as_deref(), Some("123456"));
    }

    #[test]
    fn match_rule_unknown_mode_treated_as_both() {
        let _guard = unique_env();
        let r = rule("u", "U", &["验证码"], 4, 8, "bogus", true);
        assert_eq!(match_rule("验证码123456", &r).as_deref(), Some("123456"));
        assert_eq!(match_rule("123456", &r).as_deref(), Some("123456"));
    }

    #[test]
    fn match_rule_clamps_invalid_lengths() {
        let _guard = unique_env();
        let r = rule("c", "C", &["验证码"], 10, 4, "both", true);
        assert_eq!(
            match_rule("验证码1234567890", &r).as_deref(),
            Some("1234567890")
        );
    }

    #[test]
    fn save_allows_empty_rule_list() {
        let _guard = unique_env();
        save(&[]).unwrap();
        assert!(load().is_empty());
    }

    #[test]
    fn save_rejects_too_many_rules_and_preserves_existing_file() {
        let _guard = unique_env();
        let initial = vec![rule("keep", "保留规则", &["验证码"], 4, 6, "both", true)];
        save(&initial).unwrap();

        let too_many: Vec<Rule> = (0..=MAX_RULES_COUNT)
            .map(|i| rule(&format!("r-{i}"), "规则", &["验证码"], 4, 6, "both", true))
            .collect();
        let err = save(&too_many).unwrap_err();
        assert!(err.contains("规则数量超过上限"));
        assert_eq!(load(), initial);
    }

    #[test]
    fn save_rejects_invalid_rule_fields_and_oversized_payload() {
        let _guard = unique_env();

        assert!(save(&[rule("", "无ID", &["验证码"], 4, 6, "both", true)]).is_err());
        assert!(save(&[
            rule("dup", "A", &["验证码"], 4, 6, "both", true),
            rule("dup", "B", &["OTP"], 4, 6, "both", true),
        ])
        .is_err());
        assert!(save(&[rule("a", "  ", &["验证码"], 4, 6, "both", true)]).is_err());
        assert!(save(&[rule("a", "空词", &[], 4, 6, "both", true)]).is_err());
        assert!(save(&[rule("a", "空白词", &[" "], 4, 6, "both", true)]).is_err());
        assert!(save(&[rule("a", "长度越界", &["验证码"], 1, 21, "both", true)]).is_err());
        assert!(save(&[rule("a", "长度倒挂", &["验证码"], 8, 4, "both", true)]).is_err());
        assert!(save(&[rule("a", "模式非法", &["验证码"], 4, 6, "bogus", true)]).is_err());
        assert!(save(&[rule("a", "含空字符\0", &["验证码"], 4, 6, "both", true)]).is_err());

        let huge_keywords: Vec<String> = (0..MAX_KEYWORDS_PER_RULE)
            .map(|i| format!("{i:02}-{}", "k".repeat(MAX_KEYWORD_BYTES - 3)))
            .collect();
        let oversized: Vec<Rule> = (0..20)
            .map(|i| Rule {
                id: format!("big-{i}"),
                name: format!("大规则-{i}"),
                keywords: huge_keywords.clone(),
                min_length: 4,
                max_length: 6,
                match_mode: "both".to_string(),
                enabled: true,
            })
            .collect();
        let err = save(&oversized).unwrap_err();
        assert!(err.contains("规则配置超过大小限制"));
    }

    #[test]
    fn load_recovers_from_oversized_file() {
        let _guard = unique_env();
        std::fs::create_dir_all(rules_path().parent().unwrap()).unwrap();
        std::fs::write(rules_path(), vec![b'x'; MAX_RULES_JSON_BYTES + 1]).unwrap();
        let loaded = load();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].name, "默认规则");
    }
}
