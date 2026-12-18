-- Migrate existing 3GPP papers from the combined number field and archive zip URL
-- to split type/number/revision fields and the public DynaReport URL.
UPDATE papers
SET bibtex = replace(
  replace(
    bibtex,
    '  number = {' || json_extract(metadata_json, '$.threeGpp.type') || ' '
      || json_extract(metadata_json, '$.threeGpp.number') || ' V'
      || json_extract(metadata_json, '$.threeGpp.version') || '},',
    '  type = {' || json_extract(metadata_json, '$.threeGpp.type') || '},' || char(10)
      || '  number = {' || json_extract(metadata_json, '$.threeGpp.number') || '},' || char(10)
      || '  revision = {' || json_extract(metadata_json, '$.threeGpp.version') || '},'
  ),
  '  url = {' || json_extract(metadata_json, '$.url') || '}',
  '  url = {https://www.3gpp.org/dynareport/'
    || json_extract(metadata_json, '$.threeGpp.number') || '.htm}'
)
WHERE json_extract(metadata_json, '$.threeGpp.type') IS NOT NULL;

UPDATE papers
SET metadata_json = json_set(
  metadata_json,
  '$.number', json_extract(metadata_json, '$.threeGpp.number'),
  '$.url', 'https://www.3gpp.org/dynareport/'
    || json_extract(metadata_json, '$.threeGpp.number') || '.htm'
)
WHERE json_extract(metadata_json, '$.threeGpp.type') IS NOT NULL;
