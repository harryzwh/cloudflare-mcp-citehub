-- 3GPP DynaReport URLs use the spec number without its dot (e.g. TR 22.837 -> 22837).
UPDATE papers
SET bibtex = replace(
  bibtex,
  '  url = {https://www.3gpp.org/dynareport/'
    || json_extract(metadata_json, '$.threeGpp.number') || '.htm}',
  '  url = {https://www.3gpp.org/dynareport/'
    || replace(json_extract(metadata_json, '$.threeGpp.number'), '.', '') || '.htm}'
)
WHERE json_extract(metadata_json, '$.threeGpp.type') IS NOT NULL;

UPDATE papers
SET metadata_json = json_set(
  metadata_json,
  '$.url', 'https://www.3gpp.org/dynareport/'
    || replace(json_extract(metadata_json, '$.threeGpp.number'), '.', '') || '.htm'
)
WHERE json_extract(metadata_json, '$.threeGpp.type') IS NOT NULL;
