import { describe, expect, it } from "vitest";
import { buildPubMedTerm, parsePubMedXml } from "../../src/sources/pubmed";

const xml = `<?xml version="1.0" ?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">26017442</PMID>
      <Article>
        <Journal>
          <ISSN IssnType="Print">0028-0836</ISSN>
          <JournalIssue CitedMedium="Print">
            <Volume>521</Volume>
            <Issue>7553</Issue>
            <PubDate><Year>2015</Year><Month>May</Month><Day>27</Day></PubDate>
          </JournalIssue>
          <Title>Nature</Title>
          <ISOAbbreviation>Nature</ISOAbbreviation>
        </Journal>
        <ArticleTitle>Deep learning</ArticleTitle>
        <Pagination><StartPage>436</StartPage><EndPage>444</EndPage><MedlinePgn>436-44</MedlinePgn></Pagination>
        <ELocationID EIdType="doi" ValidYN="Y">10.1038/nature14539</ELocationID>
        <Abstract>
          <AbstractText Label="BACKGROUND">First part.</AbstractText>
          <AbstractText Label="RESULTS">Second part.</AbstractText>
        </Abstract>
        <AuthorList CompleteYN="Y">
          <Author ValidYN="Y"><LastName>LeCun</LastName><ForeName>Yann</ForeName><Initials>Y</Initials></Author>
          <Author ValidYN="Y"><LastName>Bengio</LastName><ForeName>Yoshua</ForeName><Initials>Y</Initials></Author>
          <Author ValidYN="Y"><LastName>Hinton</LastName><ForeName>Geoffrey</ForeName><Initials>G</Initials></Author>
        </AuthorList>
      </Article>
    </MedlineCitation>
  </PubmedArticle>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">12345678</PMID>
      <Article>
        <Journal>
          <JournalIssue><PubDate><MedlineDate>2020 Jan-Feb</MedlineDate></PubDate></JournalIssue>
          <Title>Journal of Tests</Title>
        </Journal>
        <ArticleTitle>A <i>mixed</i> title.</ArticleTitle>
        <AuthorList><Author><CollectiveName>Test Consortium</CollectiveName></Author></AuthorList>
      </Article>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`;

describe("parsePubMedXml", () => {
  it("parses multiple articles including structured abstracts and authors", () => {
    const records = parsePubMedXml(xml);
    expect(records).toHaveLength(2);
    const first = records[0]!;
    expect(first).toMatchObject({
      title: "Deep learning",
      entryType: "article",
      isPreprint: false,
      source: "pubmed",
      journal: "Nature",
      year: 2015,
      volume: "521",
      number: "7553",
      pages: "436-444",
      issn: "0028-0836",
      doi: "10.1038/nature14539",
      pmid: "26017442",
      url: "https://pubmed.ncbi.nlm.nih.gov/26017442/",
      abstract: "BACKGROUND: First part. RESULTS: Second part.",
    });
    expect(first.authors).toEqual([
      { given: "Yann", family: "LeCun" },
      { given: "Yoshua", family: "Bengio" },
      { given: "Geoffrey", family: "Hinton" },
    ]);
    const second = records[1]!;
    expect(second.year).toBe(2020);
    expect(second.title).toBe("A mixed title.");
    expect(second.authors).toEqual([{ family: "Test Consortium" }]);
  });

  it("parses single-article XML", () => {
    const single = xml.replace(/<\/?PubmedArticleSet>/, "").split("<PubmedArticle>")[1]!;
    const records = parsePubMedXml(`<PubmedArticle>${single}`);
    expect(records).toHaveLength(1);
    expect(records[0]!.pmid).toBe("26017442");
  });
});

describe("buildPubMedTerm", () => {
  it("builds a title and first-author query", () => {
    expect(buildPubMedTerm({ title: "Deep learning", author: "LeCun, Yann" })).toBe(
      "Deep learning[Title] AND LeCun[Author]",
    );
  });
});
