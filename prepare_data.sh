#!/usr/bin/env bash
# Publish builds do not run start.sh. Bundle catalog and geometry with the backend.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data
fetch_data() {
    local target="$1" url="$2"
    if [ ! -s "$target" ]; then
        curl --fail --location --retry 3 --connect-timeout 30 "$url" --output "$target.download"
        mv "$target.download" "$target"
    fi
}
fetch_data data/complete.zip https://library.ldraw.org/library/updates/complete.zip
fetch_data data/rebrickable-parts.csv.gz https://cdn.rebrickable.com/media/downloads/parts.csv.gz
fetch_data data/rebrickable-categories.csv.gz https://cdn.rebrickable.com/media/downloads/part_categories.csv.gz
fetch_data data/rebrickable-relationships.csv.gz https://cdn.rebrickable.com/media/downloads/part_relationships.csv.gz
fetch_data data/rebrickable-elements.csv.gz https://cdn.rebrickable.com/media/downloads/elements.csv.gz
fetch_data data/rebrickable-part-mappings.csv.gz https://cdn.rebrickable.com/media/downloads/part_mappings.csv.gz
fetch_data data/rebrickable-colors.csv.gz https://cdn.rebrickable.com/media/downloads/colors.csv.gz
