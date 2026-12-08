"""Publishing must include the API and its non-git catalog assets."""
import json
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]


def test_publish_includes_python_backend_and_data_build():
    config = json.loads((ROOT / '.workshop/deploy.json').read_text())
    assert config['backend'] == {'root': '.', 'entry': 'main:app', 'runner': 'uvicorn'}
    assert 'prepare_data.sh' in config['frontend']['build']
    assert 'npm run build' in config['frontend']['build']
    subprocess.run(['bash', '-n', str(ROOT / 'prepare_data.sh')], check=True)


def test_data_preparation_retains_existing_assets():
    paths = [ROOT / 'data' / name for name in (
        'complete.zip', 'rebrickable-parts.csv.gz',
        'rebrickable-categories.csv.gz', 'rebrickable-relationships.csv.gz',
    )]
    before = [(p.stat().st_size, p.stat().st_mtime_ns) for p in paths]
    subprocess.run(['bash', str(ROOT / 'prepare_data.sh')], check=True)
    assert before == [(p.stat().st_size, p.stat().st_mtime_ns) for p in paths]


def test_production_app_serves_catalog_and_frontend():
    from main import app

    with TestClient(app) as client:
        response = client.get('/api/catalog')
        assert response.status_code == 200
        assert response.headers['content-type'].startswith('application/json')
        payload = response.json()
        # Guests get the free starter set; the full catalog needs a signed-in member.
        ids = {part['id'] for part in payload['parts']}
        assert {'3001', '3068b'} <= ids
        assert len(payload['parts']) == 177
        assert all(part.get('drawingId') for part in payload['parts'])
        health = client.get('/api/health').json()
        assert health['ok'] and health['parts'] >= 80000
        assert client.get('/').status_code == 200
        assert 'text/html' in client.get('/').headers['content-type']
        assert client.get('/api/does-not-exist').status_code == 404
