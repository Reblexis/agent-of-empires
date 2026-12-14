# [For you receipts](../docs/guides/session-for-you.md) (#2826)

Viktor, 2026-12-13: "sometimes im not sure if youre getting my for you naswers"

The controller reported receipt of card 24 at 18:02:46 PST. Its native ID was still queued at 18:19 PST, so the timestamp proves queue acceptance only. Card 23 closed as Seen. Neither reply is a test input.

The #2810 send at 18:14:10.474 PST reached the native add handler at 18:14:10.481. Its journal stayed at sending. The old launcher prefixed every worker error with a lock warning. The rejection detail was discarded. Read-only reconstruction from queued items and later user messages with earlier journal timestamps gave 100 pending at the rejection and 99 before acceptance at 18:14:46. Three further unresolved sends at 18:15:00, 18:15:10 and 18:15:15 coincided with 100 pending. Capacity is a hypothesis. No original input was replayed.
