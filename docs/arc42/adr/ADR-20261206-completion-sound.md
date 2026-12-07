# ADR-20261206: Completion sound

Status: Accepted

## Decision

- Completing a task or checklist item plays a short bell (C6 sine with a faint octave, about 1 s decay). Un-completing plays nothing.
- It plays after the edit is stored, like every other success report (no data loss rule).
- The tone is synthesised with Web Audio (`AudioContext`, two oscillators): no audio file, no request, nothing to precache.
- Settings → Appearance: *Sound when completing* *On/Off*, default *On*. Kept on this device (meta `settings`, key `completionSound`), never synced: a device setting.
- One `AudioContext` is reused. If the browser keeps it suspended (autoplay policy), it stays silent; that is not an error.

## Why

- Audible feedback makes completing satisfying, the core action of a to-do app.
- Web Audio is the platform; a file would add an asset and a format choice for one short tone.
- Whether a device makes sounds differs per device (phone vs. desktop) and losing the choice loses no data, so it is a device setting.
