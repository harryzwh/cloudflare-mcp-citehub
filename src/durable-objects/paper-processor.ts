import { classifyPdf, initSync, processPdf } from "@firecrawl/pdf-inspector-wasm";
import wasmModule from "@firecrawl/pdf-inspector-wasm/pdf_inspector_wasm_bg.wasm";
import { DurableObject } from "cloudflare:workers";
import { isScinetEnabled, type CiteHubEnv } from "../env";
import { FulltextPipeline, type FulltextResult, type PdfClassification, type PdfProcessor } from "../services/fulltext";
import { createDataSources } from "../sources";

let wasmInitialized = false;

function ensureWasm(): void {
  if (wasmInitialized) return;
  initSync({ module: wasmModule });
  wasmInitialized = true;
}

const inspectorProcessor: PdfProcessor = {
  classify(pdf: Uint8Array): PdfClassification {
    ensureWasm();
    const result = classifyPdf(pdf);
    return {
      pdfType: result.pdfType,
      pagesNeedingOcr: Array.isArray(result.pagesNeedingOcr) ? result.pagesNeedingOcr : [],
    };
  },
  convert(pdf: Uint8Array): string {
    ensureWasm();
    const result = processPdf(pdf);
    return result.markdown ?? "";
  },
};

/**
 * One Durable Object instance per Paper handles the heavy full-text pipeline.
 * It runs on the SQLite-backed Durable Object backend available on Workers Free.
 */
export class PaperProcessor extends DurableObject<CiteHubEnv> {
  async ensureFulltext(canonicalKey: string): Promise<FulltextResult> {
    const env = this.env;
    const pipeline = new FulltextPipeline({
      db: env.DB,
      bucket: env.PDF_BUCKET,
      processor: inspectorProcessor,
      sources: createDataSources(env),
      scinetEnabled: isScinetEnabled(env),
    });
    return await pipeline.run(canonicalKey);
  }
}
