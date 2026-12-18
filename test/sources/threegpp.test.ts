import { describe, expect, it } from "vitest";
import type { CiteHubEnv } from "../../src/env";
import { lookupThreeGpp } from "../../src/sources/threegpp";
import { makeThreeGppZip } from "../helpers/zip-fixture";

const env = { MCP_AUTH_TOKEN: "test" } as CiteHubEnv;

function archiveListingHtml(rows: Array<{ file: string; date: string; size?: string }>): string {
  return `<html><body><table>${rows
    .map(
      (row) =>
        `<tr><td><a href="https://www.3gpp.org/ftp/Specs/archive/38_series/38.300/${row.file}">${row.file}</a></td><td>${row.date}</td><td>${row.size ?? "1 KB"}</td></tr>`,
    )
    .join("")}</table></body></html>`;
}

function dynaReportHtml(title: string, type: string): string {
  return `<html><body><span id="titleVal">${title}</span><span id="typeVal">${type}</span></body></html>`;
}

function routeFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: Array<{ url: string; headers: Headers }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, headers: new Headers(init?.headers) });
    const route = routes[url];
    if (!route) return new Response("Not Found", { status: 404 });
    return await route();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("lookupThreeGpp", () => {
  it("resolves an exact version from the archive cover and DynaReport metadata", async () => {
    const fixture = makeThreeGppZip({
      type: "TS",
      number: "22.137",
      version: "19.1.0",
      date: "2024-03",
      release: 19,
      titleLines: ["Service requirements for Integrated Sensing and Communication;", "Stage 1"],
    });
    const zipUrl = "https://www.3gpp.org/ftp/Specs/archive/22_series/22.137/22137-j10.zip";
    const { fetchImpl, calls } = routeFetch({
      [zipUrl]: () => new Response(fixture.zipBytes.slice().buffer, { status: 200, headers: { "content-type": "application/zip" } }),
      "https://www.3gpp.org/DynaReport/22137.htm": () =>
        new Response(dynaReportHtml("Integrated Sensing and Communication", "Technical specification (TS)")),
    });

    const records = await lookupThreeGpp(
      { specNumber: "22.137", version: "19.1.0", type: "TS" },
      env,
      { fetchImpl },
    );
    expect(records).toHaveLength(1);
    const record = records[0]!;
    expect(record).toMatchObject({
      title: "Service requirements for Integrated Sensing and Communication; Stage 1 (Release 19)",
      authors: [{ family: "3GPP", corporate: true }],
      year: 2024,
      month: 3,
      entryType: "techreport",
      institution: "3rd Generation Partnership Project",
      number: "22.137",
      url: "https://www.3gpp.org/dynareport/22.137.htm",
      source: "3gpp",
      isPreprint: false,
      threeGpp: { type: "TS", number: "22.137", version: "19.1.0", release: 19 },
    });
    expect(record.abstract).toBeUndefined();
    expect(calls.map((call) => call.url)).toEqual([zipUrl]);
    const zipCall = calls.find((call) => call.url === zipUrl)!;
    expect(zipCall.headers.get("range")).toBe("bytes=0-131071");
  });

  it("selects the latest official version when no version is provided", async () => {
    const fixture = makeThreeGppZip({
      type: "TS",
      number: "38.300",
      version: "19.5.0",
      date: "2026-12",
      release: 19,
      titleLines: ["NR; NR and NG-RAN Overall Description;", "Stage-2"],
    });
    const zipUrl = "https://www.3gpp.org/ftp/Specs/archive/38_series/38.300/38300-j50.zip";
    const { fetchImpl, calls } = routeFetch({
      "https://www.3gpp.org/ftp/Specs/archive/38_series/38.300/": () =>
        new Response(
          archiveListingHtml([
            { file: "38300-200.zip", date: "2017/12/12 0:13", size: "2240 KB" },
            { file: "38300-j40.zip", date: "2026/09/25 12:58", size: "7471 KB" },
            { file: "38300-j50.zip", date: "2026/12/17 13:02", size: "7463 KB" },
            { file: "38300-gn0.zip", date: "2026/12/17 12:58", size: "3238 KB" },
          ]),
        ),
      "https://www.3gpp.org/DynaReport/38300.htm": () =>
        new Response(dynaReportHtml("NR; NR and NG-RAN Overall description; Stage-2", "Technical specification (TS)")),
      [zipUrl]: () => new Response(fixture.zipBytes.slice().buffer, { status: 200 }),
    });

    const records = await lookupThreeGpp({ specNumber: "38.300" }, env, { fetchImpl });
    expect(records).toHaveLength(1);
    expect(records[0]!.threeGpp).toEqual({ type: "TS", number: "38.300", version: "19.5.0", release: 19 });
    expect(records[0]!.number).toBe("38.300");
    expect(records[0]!.url).toBe("https://www.3gpp.org/dynareport/38.300.htm");
    expect(calls.some((call) => call.url.endsWith("38300-j40.zip"))).toBe(false);
  });

  it("returns no records for an unknown exact version", async () => {
    const { fetchImpl } = routeFetch({
      "https://www.3gpp.org/ftp/Specs/archive/38_series/38.300/38300-j60.zip": () => new Response("Not Found", { status: 404 }),
      "https://www.3gpp.org/DynaReport/38300.htm": () => new Response(dynaReportHtml("NR", "Technical specification (TS)")),
    });
    expect(await lookupThreeGpp({ specNumber: "38.300", version: "19.6.0" }, env, { fetchImpl })).toEqual([]);
  });

  it("returns cover metadata without requesting DynaReport when the cover fetch succeeds", async () => {
    const fixture = makeThreeGppZip({ number: "38.843", version: "18.0.0", date: "2024-01", release: 18 });
    const zipUrl = "https://www.3gpp.org/ftp/Specs/archive/38_series/38.843/38843-i00.zip";
    const { fetchImpl } = routeFetch({
      [zipUrl]: () => new Response(fixture.zipBytes.slice().buffer, { status: 200 }),
      "https://www.3gpp.org/DynaReport/38843.htm": () => new Response("Server error", { status: 500 }),
    });
    const records = await lookupThreeGpp({ specNumber: "38.843", version: "18.0.0" }, env, { fetchImpl });
    expect(records).toHaveLength(1);
    expect(records[0]!.number).toBe("38.843");
    expect(records[0]!.url).toBe("https://www.3gpp.org/dynareport/38.843.htm");
    expect(records[0]!.alternativeTitles).toBeUndefined();
  });
});
