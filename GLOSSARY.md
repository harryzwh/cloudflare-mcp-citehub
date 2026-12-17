# CiteHub

CiteHub is a shared library for searching, validating, and reading academic papers.

## Language

**Library**:
The global set of **Paper** records, full-text caches, and files shared by all authenticated callers. It is not isolated per user or token.

**Paper**:
The single record for one academic work in the **Library**. A **Preprint** and a **Published Version** of the same work are merged into one Paper.

**Preprint**:
A version of a **Paper** made public before formal publication, usually identified by an arXiv ID. It may belong to the same Paper as a **Published Version**.

**Published Version**:
A version of a **Paper** formally published in a journal, conference, or by a publisher, usually identified by a DOI. When present, it takes precedence over the **Preprint** as the source of metadata and full text.

**Identifier**:
An external number that locates a **Paper**, such as a DOI, arXiv ID, or PMID. One Paper may have multiple Identifiers.

**Canonical Paper Key**:
The preferred external key for a **Paper** in the database and in `paper://` URIs, chosen in priority order: DOI, arXiv ID, then `bibtex:<hash>`.

**BibTeX hash**:
A stable hash of a **Paper**'s normalized BibTeX content, used as the **Canonical Paper Key** when neither a DOI nor an arXiv ID exists.

**BibTeX Citation Key**:
The unique citation key used by `\cite` in a BibTeX entry. It is derived from the first author's family name, the year, and the first two content words of the title, and stays unique in the **Library** by appending a letter suffix on collision.

**Validated**:
The state of an input BibTeX entry that matched a trusted source via a direct identifier hit or via title, first author, and year, and was then rewritten from the source metadata.

**Reading Level**:
One of the four reading outputs for a **Paper**: `abs` (abstract), `fulltext` (Markdown full text), `bibtex` (BibTeX entry), or `pdf` (PDF download link).

**Scanned PDF**:
A PDF without a reliable text layer that would require OCR. It is never converted to Markdown or stored in R2; only its status is recorded on the **Paper**.
