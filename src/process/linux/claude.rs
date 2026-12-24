use std::path::Path;

pub(crate) struct Handoff<'a> {
    pub owner: &'a str,
    pub profile: &'a str,
    pub cwd: &'a str,
    pub store: &'a Path,
    pub old: &'a str,
    pub next: &'a str,
    pub transcript: &'a Path,
    pub pane: u32,
}

impl Handoff<'_> {
    pub(crate) fn successor(&self, proc: &Path) -> Option<u32> {
        use std::fs;
        let mut original = None;
        let mut successor = None;
        for entry in fs::read_dir(self.store.join("sessions")).ok()? {
            let path = entry.ok()?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let row: serde_json::Value = serde_json::from_slice(&fs::read(&path).ok()?).ok()?;
            let id = row["sessionId"].as_str();
            if id != Some(self.old) && id != Some(self.next) {
                continue;
            }
            let pid = u32::try_from(row["pid"].as_u64()?).ok()?;
            if row["cwd"] != self.cwd || path.file_stem()?.to_str()? != pid.to_string() {
                return None;
            }
            let dir = proc.join(pid.to_string());
            let env = fs::read_to_string(dir.join("environ")).ok()?;
            for (key, value) in [
                ("AOE_PROFILE", self.profile),
                ("AOE_INSTANCE_ID", self.owner),
                ("CLAUDE_CONFIG_DIR", self.store.to_str()?),
            ] {
                let mut values = env
                    .split('\0')
                    .filter_map(|s| s.split_once('='))
                    .filter(|(k, _)| *k == key);
                if values.next()?.1 != value || values.next().is_some() {
                    return None;
                }
            }
            let command = fs::read_to_string(dir.join("cmdline")).ok()?;
            let args: Vec<_> = command.split_terminator('\0').collect();
            let arg = |flag: &str| {
                let mut values = args.windows(2).filter(|pair| pair[0] == flag);
                let value = values.next()?[1];
                values.next().is_none().then_some(value)
            };
            if id == Some(self.old) {
                if arg("--resume")? != self.old || original.replace(pid).is_some() {
                    return None;
                }
            } else if arg("--session-id")? != self.next
                || !args.contains(&"--fork-session")
                || Path::new(arg("--resume")?) != self.transcript
                || successor.replace(pid).is_some()
            {
                return None;
            }
        }
        let original = original?;
        let successor = successor?;
        let mut pid = successor;
        let mut saw_original = false;
        for _ in 0..32 {
            if pid <= 1 {
                return None;
            }
            if pid == self.pane {
                return saw_original.then_some(successor);
            }
            saw_original |= pid == original;
            let stat = fs::read_to_string(proc.join(pid.to_string()).join("stat")).ok()?;
            pid = stat
                .rsplit_once(')')?
                .1
                .split_whitespace()
                .nth(1)?
                .parse()
                .ok()?;
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn wrapper_continuation_requires_a_unique_live_descendant_in_the_bound_store() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let store = root.join("account");
        let sessions = store.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        let transcript = store.join("old.jsonl");
        let env = format!(
            "AOE_PROFILE=main\0AOE_INSTANCE_ID=tab\0CLAUDE_CONFIG_DIR={}\0",
            store.display()
        );
        let seed = |pid: u32, parent: u32, id: &str, args: &str| {
            let dir = root.join(pid.to_string());
            fs::create_dir_all(&dir).unwrap();
            fs::write(
                dir.join("stat"),
                format!("{pid} (name with spaces) S {parent} 0"),
            )
            .unwrap();
            fs::write(dir.join("environ"), &env).unwrap();
            fs::write(dir.join("cmdline"), format!("claude\0{args}\0")).unwrap();
            fs::write(
                sessions.join(format!("{pid}.json")),
                serde_json::json!({"pid":pid,"sessionId":id,"cwd":"/project"}).to_string(),
            )
            .unwrap();
        };
        seed(10, 9, "old", "--resume\0old");
        let args = format!(
            "--session-id\0new\0--fork-session\0--resume\0{}",
            transcript.display()
        );
        seed(11, 10, "new", &args);
        let mut h = Handoff {
            owner: "tab",
            profile: "main",
            cwd: "/project",
            store: &store,
            old: "old",
            next: "new",
            transcript: &transcript,
            pane: 9,
        };
        assert_eq!(h.successor(root), Some(11));
        h.profile = "other";
        assert_eq!(h.successor(root), None);
        h.profile = "main";
        h.pane = 8;
        assert_eq!(h.successor(root), None);
        h.pane = 9;
        seed(11, 10, "new", "--session-id\0new\0--resume\0foreign");
        assert_eq!(h.successor(root), None);
        seed(11, 10, "new", &args);
        seed(12, 10, "new", &args);
        assert_eq!(h.successor(root), None);
    }
}
