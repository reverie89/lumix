import { describe, expect, it } from "vitest";
import {
  CINEMAOS_HIDDEN_CATALOGS,
  expandCinemaosCatalogs,
  getCinemaosQuery,
  normalizeCinemaosTiers,
} from "./cinemaos-catalogs.js";

describe("cinemaos catalogs", () => {
  it("expands a streaming service into movie and series rows", () => {
    expect(
      expandCinemaosCatalogs({
        order: ["service", "network"],
        service: ["Netflix", "Disney+"],
        network: [],
      }),
    ).toEqual([
      "cinemaos.movie.Netflix",
      "cinemaos.series.Netflix",
      "cinemaos.movie.Disney+",
      "cinemaos.series.Disney+",
    ]);
  });

  it("expands a network into a series row only", () => {
    expect(
      expandCinemaosCatalogs({
        service: [],
        network: ["BBC One", "Cartoon Network"],
      }),
    ).toEqual([
      "cinemaos.series.BBC One",
      "cinemaos.series.Cartoon Network",
    ]);
  });

  it("normalizes order, expands __all__ and drops unknowns", () => {
    expect(
      normalizeCinemaosTiers({
        order: ["network", "bogus"],
        service: ["__all__", "Unknown"],
        network: ["AMC", "AMC", "Nope"],
      }),
    ).toEqual({
      order: ["network", "service"],
      service: [
        "Netflix",
        "Disney+",
        "Prime Video",
        "Hulu",
        "Peacock",
        "Paramount+",
        "HBO Max",
        "Apple TV+",
      ],
      network: ["AMC"],
    });
  });

  it("maps known catalog names to TMDB filters and rejects wrong types", () => {
    expect(getCinemaosQuery("Netflix", "movie")).toEqual({
      requestID: "filterMovie",
      watchProviderId: 8,
    });
    expect(getCinemaosQuery("Netflix", "series")).toEqual({
      requestID: "filterTv",
      watchProviderId: 8,
    });
    expect(getCinemaosQuery("AMC", "series")).toEqual({
      requestID: "filterTv",
      networkId: 174,
    });
    expect(getCinemaosQuery("AMC", "movie")).toBeNull();
    expect(getCinemaosQuery("Search", "movie")).toBeNull();
    expect(CINEMAOS_HIDDEN_CATALOGS).toEqual([
      "cinemaos.series.Search",
      "cinemaos.movie.Search",
    ]);
  });
});
