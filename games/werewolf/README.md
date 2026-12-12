# Glomere Werewolf

The game is a separate `/games/werewolf/` page, linked from the existing games home. Its UI calls the `werewolf_*` Supabase RPCs; the browser never reads the role, action, or room tables directly.

## Enable multiplayer

Apply `supabase/migrations/20261212000000_werewolf.sql` to the existing Supabase project before opening the game. In Supabase Dashboard, open **SQL Editor**, paste the migration, and run it. The migration creates isolated tables, enables RLS, revokes direct table access from `anon` and `authenticated`, and grants only the player-token-checked RPCs. It does not change the tables or policies used by the other games.

The existing public Supabase URL and publishable key in `games/config.js` are sufficient for these RPCs. No service-role key or other secret belongs in the browser. A random per-player capability token is generated in the browser, kept in local storage for reconnects, and stored only as a SHA-256 hash in the database.

## Rules in this version

- 6–12 players; one wolf per four players (rounded down), one Seer, one Witch, and the rest Villagers.
- The host starts after all other players mark themselves ready.
- Night actions run in order: wolf attack, Seer inspection, Witch healing/poison. Missing living roles are skipped automatically.
- Day discussion uses a room chat; the host opens the vote. A player is eliminated only when one choice receives more than half of living players' votes. Otherwise, the vote ties and the next night begins.
- Town wins when no wolves remain; wolves win when their living count reaches or exceeds the town's. Roles are revealed after the game ends.

The database is the authoritative rule engine and phase narrator. Narration is deterministic and localized in the UI; this version does not call a generative AI service, so no model API key is needed. Adding LLM-generated narration later would require a server-side function and a securely stored provider key.

## Verification notes

This repository is a static site with no package manifest or build script. JavaScript syntax and whitespace checks can run locally. The migration must still be applied to the connected Supabase project to verify it against that database; it is intentionally not applied remotely as part of a source-only commit.
