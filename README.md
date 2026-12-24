<p align="center">
  <img alt="lumix logo" width=256 height=256 src="public/img/lumix.ico"></img>
</p>

# lumix

A stremio addon to stream dramas, series and movies. Enriched with
[TMDB](https://themoviedb.org) artwork and descriptions (set `TMDB_API_KEY` in
the env file; without it the providers' own data is used). Catalog providers:
kisskh, 欧乐, 酷播 and CinemaOS; MacCMS is stream-only.

# How to use

- The default config serves every provider's catalogs and streams.
- On the config page you can enable, remove or reorder catalog providers and
  pick their Explore categories.
- Sources are supplied by the server — there is nothing to enter. A warning
  appears if the source file is missing or invalid.
- Switch the page and your Stremio catalogs to Chinese with **中文** at the top.

## Directly from the website

1. Open your deployment's landing page (a local server uses
   [http://localhost:55913](http://localhost:55913)).
2. Choose providers, their order and Explore categories.
3. Install with your preferred method.

# Self-host / Development

## Self-host

To run this addon you can run the stable version (latest) with a `compose.yaml` like this:

```yaml
services:
  lumix:
    image: ghcr.io/reverie89/lumix:latest
    container_name: lumix
    ports:
      - 55913:55913
    environment: # more info in .env.example
      ## Timezone for log timestamps (IANA name); a bare container defaults to UTC
      # - TZ=Asia/Shanghai

      ## The Movie Database (TMDB) Read Only Access Token. Enriches catalogs and
      ## metas with artwork/descriptions; leave empty to skip the TMDB feature
      - TMDB_API_KEY=

      # Addon configuration
      ## Min title matching score (higher mean only very similar title matches, 0 - 100) | 75
      - MIN_MATCHING_SCORE=
      ## Match ignore words | ["uncut", "uncut version", "uncut ver."]
      - MATCH_IGNORES=

      # Server configuration
      ## Rate-limit keys from x-forwarded-for/cf-connecting-ip (true); false uses the socket address | true
      - TRUST_PROXY=
      ## Warm each default board's first two pages on startup, paced to go easy on upstream | true
      - WARM_CACHE=
      ## Maximum timeout in milliseconds | 7000
      - RETRY_TIMEOUT_MS=
      ## Delay in milliseconds between retries with exponential backoff | 5000
      - RETRY_DELAY_MS=
      ## Retry jitter | 500
      - RETRY_JITTER_MS=

      ## Bind address of the internal listener. Docker: set 0.0.0.0 inside the container and publish the port to the host loopback only | 127.0.0.1
      - INTERNAL_HOST=
      # Internal visits dashboard (a second, loopback-only listener; also switches the visit log)
      ## Port for the dashboard; empty keeps it off | off
      - INTERNAL_PORT=

      # Rate limit
      ## Catalog window minutes / request limit per provider (pages already cached don't count) | 10 / 200
      - CATALOG_WINDOW_MINUTES=
      - CATALOG_REQUEST_LIMIT=
      ## Meta window minutes / request limit | 10 / 60
      - META_WINDOW_MINUTES=
      - META_REQUEST_LIMIT=
      ## Stream window minutes / request limit | 10 / 40
      - STREAM_WINDOW_MINUTES=
      - STREAM_REQUEST_LIMIT=
      ## HLS playlist proxy distinct playlist URLs in the stream window | 120
      - HLS_PROXY_REQUEST_LIMIT=
      ## Subtitles window minutes / request limit (repeats of the same item share one slot) | 10 / 60
      - SUBTITLES_WINDOW_MINUTES=
      - SUBTITLES_REQUEST_LIMIT=
      ## Subtitle VTT proxy distinct track URLs in the subtitles window | 120
      - SUBTITLES_PROXY_REQUEST_LIMIT=

      # Outbound proxy
      ## Mediaflow-style proxy wrapper. Used for TMDB when PROXY_TMDB is on and for subtitle fallback requests (kisskh, CinemaOS) when PROXY_KISSKH_SUBTITLE is on | ""
      - PROXY_URL=
      ## Proxy wrapper port | 443
      - PROXY_PORT=
      ## Route TMDB requests through the proxy wrapper | false
      - PROXY_TMDB=
      ## Route subtitle fallback requests through the proxy wrapper (kisskh, CinemaOS) | false
      - PROXY_KISSKH_SUBTITLE=
      ## Webshare rotating proxy for kisskh requests | ""
      - PROXY_WEBSHARE_URL=
      ## Webshare proxy port | 80
      - PROXY_WEBSHARE_PORT=
      - PROXY_WEBSHARE_USERNAME=
      - PROXY_WEBSHARE_PASSWORD=

      # Boolean flags accept true/false/1/0; leaving a var empty applies the default shown after "|"
    volumes:
      - data:/app/data # persists ./data/lumix.db
      # Server-private provider sources: extract the bundled template from
      # the container with `docker cp lumix:/app/sources.yaml.example ./sources.yaml`,
      # then replace the placeholder hosts; missing boots degraded.
      - ./sources.yaml:/app/sources.yaml:ro
    restart: unless-stopped
volumes:
  data:
```

Or with docker run:

```sh
docker run -d \
  --name lumix \
  -p 55913:55913 \
  --env-file .env \
  --volume ./data:/app/data \
  --volume ./sources.yaml:/app/sources.yaml:ro \
  --restart unless-stopped \
  ghcr.io/reverie89/lumix:latest
```

- All env vars are optional; the `|` comment shows the default. Set
  `TMDB_API_KEY` for TMDB artwork and descriptions.
- Provider sources and labels live only in the server-private
  `/app/sources.yaml`. Config links carry just language, provider order and
  catalog tiers; a legacy `mirrors` field is ignored.
- Playback is the only visible source detail: a returned stream URL may expose
  the hostname Stremio has to contact.
- The public port is always `55913`; data lives at `./data/lumix.db` (mount
  `/app/data` in Docker).
- `INTERNAL_PORT` enables the private visit log and dashboard. Never expose
  it publicly — bind it to loopback (`-p 127.0.0.1:55914:55914` with
  `INTERNAL_HOST=0.0.0.0`) or tunnel over SSH.
- See [`.env.example`](.env.example) for every setting.

## Development

### Start the source

Install the dependencies

```sh
npm install
```

Start the development server (no hot reload)

```sh
npm run dev
```

Build to deploy as a standalone server

```sh
npm run build
```

Run the standalone server

```sh
npm start
```
