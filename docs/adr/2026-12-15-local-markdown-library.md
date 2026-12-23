# Local Markdown library

Explorer opens first. It filters the current folder without consulting the
library. The native tree stops at 25,000 entries or depth 48. The flat list
ranks the available tree before applying its 1,500-result display limit.

Opening the library reads the last selection and its matching cache. It never
starts a scan, even if the cache is missing or old. Only the index button
starts a walk. The scanner merges nested roots and skips dependency, build and
cache directories. It does not traverse directory links or index file links
outside the selected roots. Changing the selection hides previous results.

The cache header records the exact roots. Old home indexes are never loaded.
The local cache stores paths, timestamps, sizes and fingerprints, not document
text. A stopped or failed walk leaves the last completed index intact. An
atomic rename publishes a changed index. Unchanged files reuse fingerprints.
Text search is off by default and requires at least three characters.

Name and folder matches use the in-memory snapshot. Text search reads one file
per copy group, starts with recent documents, and returns snippets. Each pass
has a time/result budget and searches files up to 8 MiB; the sidebar shows when
more of the index remains to be searched. No content is uploaded.
