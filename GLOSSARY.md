# CiteHub

CiteHub is a shared library for searching, validating, and reading academic papers and 3GPP technical specifications.

## Language

**Library**:
The global set of **Paper** records, full-text caches, and files shared by all authenticated callers. It is not isolated per user or token.

**Paper**:
The single record for one academic work or one **3GPP Specification Version** in the **Library**. A **Preprint** and a **Published Version** of the same work are merged into one Paper; different versions of a 3GPP specification are separate Papers.

**3GPP Specification**:
A Technical Specification (TS) or Technical Report (TR) published by 3GPP, identified by a specification number such as `38.300`.

**3GPP Specification Version**:
One version of a **3GPP Specification**, identified together with its number and version (for example `38.300@19.5.0`). Each version is its own **Paper** because its BibTeX, release date, full text, and Word file are version-specific.

**Release**:
A 3GPP release series, usually the major version number of a specification such as `19` for Release 19. Official specification titles include it as `(Release NN)`.

**Scope**:
The `1 Scope` clause of a 3GPP TS/TR describing what the specification covers. It serves as the abstract of a **3GPP Specification Version** when cached.

**Preprint**:
A version of a **Paper** made public before formal publication, usually identified by an arXiv ID. It may belong to the same Paper as a **Published Version**.

**Published Version**:
A version of a **Paper** formally published in a journal, conference, or by a publisher, usually identified by a DOI. When present, it takes precedence over the **Preprint** as the source of metadata and full text.

**Identifier**:
An external number or reference that locates a **Paper**, such as a DOI, arXiv ID, PMID, or **3GPP Specification Reference**. One Paper may have multiple Identifiers.

**Canonical Paper Key**:
The preferred external key for a **Paper** in the database and in `paper://` URIs, chosen in priority order: DOI, arXiv ID, 3GPP specification version (`3gpp:<number>@<version>`), then `bibtex:<hash>`.

**BibTeX hash**:
A stable hash of a **Paper**'s normalized BibTeX content, used as the **Canonical Paper Key** when no DOI, arXiv ID, or 3GPP specification version exists.

**BibTeX Citation Key**:
The unique citation key used by `\cite` in a BibTeX entry. For ordinary papers it is derived from the first author's family name, the year, and the first two content words of the title; for 3GPP specifications it is derived from the specification number and version (for example `3gpp38300v19_5_0`). It stays unique in the **Library** by appending a letter suffix on collision.

**Validated**:
The state of an input BibTeX entry that matched a trusted source via a direct identifier hit, via title + first author + year, or (for a **3GPP Specification Version**) via specification number + normalized title, and was then rewritten from the source metadata.

**Reading Level**:
One of the four reading outputs for a **Paper**: `abs` (abstract, or the **Scope** for a 3GPP specification), `fulltext` (Markdown full text), `bibtex` (BibTeX entry), or `pdf` (PDF download link; for a 3GPP specification, the Word `.docx` download link).

**Scanned PDF**:
A PDF without a reliable text layer that would require OCR. It is never converted to Markdown or stored in R2; only its status is recorded on the **Paper**.
