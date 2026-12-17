import { describe, expect, it } from "vitest";
import { extractScinetPdfUrl } from "../../src/sources/scinet";
import { htmlToMarkdown } from "../../src/sources/html-to-markdown";

describe("extractScinetPdfUrl", () => {
  it("extracts and resolves an iframe source inside div.pdf", () => {
    const html = `<html><body><div class = "pdf"><iframe src = "/storage/infobird/5547686/abc/Deep-learning.pdf#view=FitH&navpanes=0"></iframe></div></body></html>`;
    expect(extractScinetPdfUrl(html, "https://sci-net.xyz/10.1038/nature14539")).toBe(
      "https://sci-net.xyz/storage/infobird/5547686/abc/Deep-learning.pdf",
    );
  });

  it("extracts an anchor link and returns undefined when absent", () => {
    expect(
      extractScinetPdfUrl(`<div class="pdf"><a href="https://files.example.com/paper.pdf">PDF</a></div>`, "https://sci-net.xyz/x"),
    ).toBe("https://files.example.com/paper.pdf");
    expect(extractScinetPdfUrl(`<div class="paper">No PDF</div>`, "https://sci-net.xyz/x")).toBeUndefined();
  });
});

describe("htmlToMarkdown", () => {
  it("converts article content, removes navigation and scripts, and preserves math alt text", () => {
    const html = `<!doctype html><html><body>
      <nav>Site navigation</nav>
      <script>alert(1)</script>
      <article>
        <h1>Deep Learning</h1>
        <p>First paragraph with <math alttext="x^2"><mi>x</mi></math>.</p>
        <h2>Methods</h2>
        <ul><li>One</li><li>Two</li></ul>
      </article>
      <footer>Footer text</footer>
    </body></html>`;
    const md = htmlToMarkdown(html);
    expect(md).toContain("# Deep Learning");
    expect(md).toContain("First paragraph with $x^2$.");
    expect(md).toContain("- One");
    expect(md).not.toContain("Site navigation");
    expect(md).not.toContain("alert(1)");
    expect(md).not.toContain("Footer text");
  });
});
