import {
  CatalogHandlerArgs,
  ContentType,
  MetaDetail,
  MetaPreview,
  Stream,
  Subtitle,
} from "@stremio-addon/sdk";
import { uuidv7 } from "uuidv7";
import ProviderService from "../service/provider/provider-service.js";
import { MirrorFailover } from "../service/mirror-failover.js";
import { providerSourceUrls } from "../service/source-resolver.js";
import StreamService from "../service/resource/stream-service.js";
import { cache, TTL_MS } from "../utils/cache.js";
import {
  BROWSER_HEADERS,
  PROVIDER_LABELS,
  SHORT_NAME,
} from "../utils/constant.js";
import { Prefix, Provider, UserConfig } from "../utils/config.js";
import { handleError, RateLimitError } from "../utils/error.js";
import {
  cleanUrl,
  formatStreamPresentation,
} from "../utils/format.js";
import { Logger } from "../utils/logger.js";
import { upsertStream } from "../db/queries.js";
import { ContentDetail } from "./meta.js";

export abstract class BaseProvider {
  protected headers: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
    ...BROWSER_HEADERS,
  };
  protected logger: Logger;
  readonly displayName: string;
  name: Provider;
  abstract supportedPrefix: Prefix[];
  // Deployment sources are the only upstream bases; failover owns the
  // origin-keyed success/fail memory shared across requests.
  abstract readonly failover: MirrorFailover;
  // The ContentDetail field carrying this provider's external id — db
  // stream lookups key on `${name}:${externalId}`. Stream-only maccms keys on
  // the inbound content id (no provider-scoped id exists).
  protected abstract providerIdField:
    | "kisskhId"
    | "oleId"
    | "kubbId"
    | "cinemaosId"
    | "id";
  /**
   * Opt-in TMDB type verification (see tmdb.verifyType): catalog/search rows
   * drop items whose verified type confidently contradicts the row. Off
   * keeps every row the provider's upstream gave it.
   */
  protected readonly verifyTypes: boolean = false;

  constructor(name: Provider) {
    this.name = name;
    this.logger = new Logger(name);
    this.displayName = `${SHORT_NAME}/${PROVIDER_LABELS[this.name] ?? this.name}`;
  }

  /**
   * Best-effort read across this provider's deployment sources: invoke run
   * on each configured source in order and return the first non-null result.
   * Failed sources are skipped; rate limits propagate once every source has
   * been tried. Null means every source failed or had no data — callers keep
   * their existing error/empty-result behavior.
   */
  protected async trySources<T>(
    run: (source: string) => Promise<T | null>,
    sources: string[] = providerSourceUrls(this.name),
  ): Promise<T | null> {
    let rateLimitError: unknown = null;
    for (const source of sources) {
      try {
        const result = await run(source);
        if (result != null) return result;
      } catch (error) {
        if (error instanceof RateLimitError) {
          rateLimitError = error;
          continue;
        }
        handleError(error, this.logger, `Source failed | ${this.name}`);
      }
    }
    if (rateLimitError) throw rateLimitError;
    return null;
  }

  /**
   * Per-config stream-cache discriminator for providers whose stream rows are
   * filtered by user settings (CinemaOS language/quality). Empty means the
   * provider's streams do not depend on config beyond the required enablement.
   */
  streamCacheKey(_config: UserConfig): string {
    return "";
  }

  /** Per-config catalog-cache discriminator for providers whose catalog rows
   * depend on user filters or learned availability (CinemaOS). Empty keeps
   * the shared catalog key unchanged for other providers. */
  catalogCacheKey(_config: UserConfig): string {
    return "";
  }

  /** Whether a stored/live stream label survives the provider's config
   * filters. Other providers keep every row. */
  protected allowsStreamLabel(
    _label: string | null | undefined,
    _config: UserConfig,
  ): boolean {
    return true;
  }

  /** Per-request catalog post-processing after the raw metadata cache lookup.
   * CinemaOS applies stored availability snapshots here so visibility follows
   * filters and stale titles refresh without re-fetching or rewriting cached
   * metadata. */
  async filterCatalogMetas(
    metas: MetaPreview[],
    _config: UserConfig,
  ): Promise<MetaPreview[]> {
    return metas;
  }

  /**
   * Stream resolution shared by every provider: memory cache → db streams →
   * search fallback (resolveStreamTarget) → live generation. Non-empty
   * results are cached for the stream TTL; a rate-limited upstream yields
   * a placeholder stream so clients show a retryable row instead of an
   * empty player.
   */
  async getStreams(
    content: ContentDetail,
    config: UserConfig,
  ): Promise<Stream[]> {
    this.logger.log(`Stream | ${content.title} ${content.id}`);
    const { type, season, episode, id } = content;
    const filterKey = this.streamCacheKey(config);
    const streamKey = `streams:${type}:${this.name}:${id}:${season}:${episode}${filterKey ? `:${filterKey}` : ""}`;
    try {
      const cached = cache.get(streamKey);
      if (cached) return cached;
      const dbStreams = await StreamService.getDbStreams(
        `${this.name}:${content[this.providerIdField]}`,
        season ?? 1,
        episode ?? 1,
        this.displayName,
        (label) => this.allowsStreamLabel(label, config),
      );
      if (dbStreams.length > 0) {
        const wrapped = dbStreams.map((stream) => this.wrapStream(stream));
        cache.set(streamKey, wrapped, TTL_MS.stream);
        return wrapped;
      }
      const target = await this.resolveStreamTarget(content, config);
      if (target === null) {
        this.logger.log("No results");
        return [];
      }
      const streams = (await this.generateStreams(target, content, config)).map(
        (stream) => this.wrapStream(stream),
      );
      if (streams.length > 0) cache.set(streamKey, streams, TTL_MS.stream);
      return streams;
    } catch (error: any) {
      handleError(error, this.logger);
      if (error instanceof RateLimitError) {
        return [
          StreamService.rateLimitPlaceholder(this.displayName, this.name),
        ];
      }
      return [];
    }
  }

  /**
   * The external stream id for a content: its own id when the content
   * carries one, else the provider's title search with the shared matcher —
   * it throws when no row confidently matches the requested title, and
   * getStreams turns that into no streams (a lookalike row must never
   * stream). Numeric for kisskh/ole; kubb's alphanumeric key rides the
   * string side.
   */
  protected abstract resolveStreamTarget(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<number | string | null>;

  /**
   * The provider's own content id for detail/meta lookups: the id the
   * content already carries when present, else the provider's title match.
   * Null means the provider does not have the title — callers return no
   * detail instead of querying upstream with a foreign imdb/tmdb id.
   */
  protected async resolveDetailId(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<string | null> {
    const existing = content[this.providerIdField];
    if (existing) return existing.toString();
    const target = await this.resolveStreamTarget(content, config);
    return target === null ? null : target.toString();
  }

  protected abstract generateStreams(
    extId: number | string,
    content: ContentDetail,
    config: UserConfig,
  ): Promise<Stream[]>;

  /**
   * Build the playable stream row for a resolved url and persist it — one
   * shape for every provider so the live response and the db cache can't
   * drift. The content-linkage sync rides along fire-and-forget: the
   * stream itself doesn't need it, so the response never blocks on the
   * TMDB round-trip.
   */
  /**
   * The url persisted for db replays. The default strips the query so one
   * row accumulates per upstream asset; providers whose urls carry their
   * playback credential in the query (signed m3u8s) override to keep it —
   * a stripped signature is an unplayable replay.
   */
  protected dbStreamUrl(url: string): string {
    return cleanUrl(url);
  }

  /**
   * The url rendered in stream responses and provider caches. Defaults to
   * the resolved upstream url; providers whose playback must pass through an
   * addon proxy override this with an origin-independent path. Applied to
   * both live stream rows and DB replays before caching, while persisted rows
   * keep `dbStreamUrl`.
   */
  protected playbackUrl(url: string): string {
    return url;
  }

  private wrapStream(stream: Stream): Stream {
    return stream.url ? { ...stream, url: this.playbackUrl(stream.url) } : stream;
  }

  protected async buildStream(
    extId: number | string,
    url: string,
    content: ContentDetail,
    config: UserConfig,
    opts: { source?: string | undefined; label?: string | undefined } = {},
  ): Promise<Stream[]> {
    const { title, year, season, episode } = content;
    const streamSeason = season ?? 1;
    // The stream row FKs provider_content: persist the unlinked row first,
    // then let the fire-and-forget TMDB sync link it.
    await ProviderService.persistContentMapping(
      null,
      this.name,
      extId,
      title,
      { year },
    );
    ProviderService.syncContentAndProvider(
      content,
      extId.toString(),
      this.name,
      config,
    ).catch((error) => handleError(error, this.logger, `Sync content failed`));
    const presentation = formatStreamPresentation({
      provider: this.name,
      displayName: this.displayName,
      title,
      year,
      season,
      episode,
      source: opts.source,
      label: opts.label,
    });
    const streamDatas: Stream[] = [
      {
        url: url,
        name: presentation.name,
        description: presentation.description,
        behaviorHints: {
          notWebReady: true,
          bingeGroup: presentation.bingeGroup,
          filename: presentation.filename,
        },
      },
    ];
    await upsertStream([
      {
        id: uuidv7(),
        providerContentId: `${this.name}:${extId}`,
        provider: this.name,
        externalId: extId.toString(),
        source: opts.source ?? null,
        label: opts.label ?? null,
        season: streamSeason.toString(),
        episode: episode?.toString() ?? "1",
        url: this.dbStreamUrl(url),
        ttl: TTL_MS.stream,
      },
    ]);
    return streamDatas;
  }

  /**
   * Catalog item → Stremio preview; the poster resolves DB-first (see
   * ProviderService.resolveProviderPoster), whose `verifiedType` rides along
   * for providers that gate their rows on it. `background` pins the
   * background image; unset means the resolved poster. Movies point their
   * default video at season 1, episode 1.
   */
  protected async toPreview(
    item: { id: number | string },
    name: string,
    type: ContentType,
    fallbackPoster: string,
    opts: {
      background?: string | undefined;
      lookupTmdbId?: string | number | undefined;
    } = {},
  ): Promise<{ meta: MetaDetail; verifiedType: "series" | "movie" | null }> {
    const id = `${this.name}:${item.id}`;
    const { poster, verifiedType } = await ProviderService.resolveProviderPoster(
      this.name,
      item.id,
      name,
      fallbackPoster,
      type,
      opts.lookupTmdbId,
      this.verifyTypes,
    );
    const meta: MetaDetail = {
      id,
      name,
      type,
      background: opts.background ?? poster,
      poster,
    };
    if (type === "movie") {
      meta.behaviorHints = { defaultVideoId: `${id}:1:1` };
    }
    return { meta, verifiedType };
  }

  /**
   * Meta release date overridden by the TMDB match's year — TMDB years are
   * reliable where provider year fields drift.
   */
  protected tmdbReleaseDate(
    year: number,
    date: string,
    tmdbDetail: ContentDetail | null,
  ): { year: number; date: string } {
    if (tmdbDetail && Number.isFinite(tmdbDetail.year) && tmdbDetail.year > 0) {
      const tmdbDate = new Date();
      tmdbDate.setFullYear(tmdbDetail.year);
      return { year: tmdbDetail.year, date: tmdbDate.toISOString() };
    }
    return { year, date };
  }

  abstract searchCatalog(
    args: CatalogHandlerArgs,
    config: UserConfig,
  ): Promise<MetaPreview[]>;

  abstract getCatalog(
    args: CatalogHandlerArgs,
    config: UserConfig,
  ): Promise<MetaPreview[]>;

  abstract getMeta(
    content: ContentDetail,
    type: ContentType,
    config?: UserConfig,
  ): Promise<MetaDetail | null>;

  abstract getSubtitles(
    content: ContentDetail,
    config?: UserConfig,
  ): Promise<Subtitle[]>;

  /**
   * @param pageSize total items per page
   * @param skip how much to skip
   * @returns page from 1
   */
  getPage(pageSize: number, skip?: number) {
    return skip ? Math.ceil(skip / pageSize) + 1 : 1;
  }
}
