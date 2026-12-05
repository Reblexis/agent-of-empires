# Send queue on the runtime line, 2026-12-05

- Source: branch fix/send-waits-for-empty-input on feature/task-parents-any-state (104ad512e). No PR (runtime line).
- Binary: ~/.local/bin/aoe sha256 2da349245271c507... Previous kept as ~/.local/bin/aoe.prev-before-send-queue (247d20df114f...).
- Verified live: draft "my unsent draft" stayed untouched while `aoe send` queued; typing continued; after submit the message was typed 3 s after the box emptied and answered separately; after Ctrl-U the second queued message went the same way; band showed "1 message waiting for your input to be empty" on desktop and Pixel 7 views; Read view shows prompts absorbed mid-turn (queued_command attachments, 0 duplicates in 623 real cases).
- Not covered: the ms race between the empty-box check and the keystrokes; agents other than Claude Code are still typed into at once.
- Rollback: cp ~/.local/bin/aoe.prev-before-send-queue ~/.local/bin/aoe.new && mv ~/.local/bin/aoe.new ~/.local/bin/aoe && systemctl --user restart aoe-serve
