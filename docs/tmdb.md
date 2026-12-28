# Movies and TV (TMDB) for recommendations

Keys are in `~/Vault/tmdb.env` (`TMDB_READ_TOKEN`, a v4 bearer token, and `TMDB_API_KEY`, v3). Load them in the process (`set -a; . ~/Vault/tmdb.env; set +a`). Never print them, put them in git or a URL you log, or hand them to members or guests. There's no Desktop module yet.

| Need | Call (`Authorization: Bearer $TMDB_READ_TOKEN`) |
| --- | --- |
| Find a title | `GET https://api.themoviedb.org/3/search/multi?query=...` (or `search/movie`, `search/tv`) |
| What's trending | `GET /3/trending/{movie,tv,all}/{day,week}` |
| More like this | `GET /3/{movie,tv}/{id}/recommendations` and `/similar` |
| By taste | `GET /3/discover/{movie,tv}?with_genres=..&sort_by=vote_average.desc&vote_count.gte=200` |
| Details + cast | `GET /3/{movie,tv}/{id}?append_to_response=credits,videos,watch/providers` |
| Where to watch (US) | `GET /3/{movie,tv}/{id}/watch/providers`, then `results.US` (flatrate, rent, buy). Credit JustWatch when showing it. |
| Genres | `GET /3/genre/{movie,tv}/list` |

Images: `https://image.tmdb.org/t/p/w342{poster_path}` (w185 for small rows). Show the TMDB attribution where recommendations appear.

## Building on it

For a Desktop recommendations feature, add `local-host/tmdb.mjs` with `createTmdb({ dataDir, fetchImpl, keyFile })`:

- Routes: `GET /local/tv/search?q=`, `/local/tv/recs?id=&type=`, `/local/tv/trending`. All owner `accessCheck`; the key stays server-side.
- A 1-day cache for details and genres, 1 hour for trending.
- Mock-fetch tests, plus a row in `docs/agent-services.md`.

Recommendations should come from what the owner actually watched or liked (saved context, music moods), not generic top-10 lists.
