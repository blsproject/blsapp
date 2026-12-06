"""JSON backup download, validated restore, cancellation and persistence."""
import json
import os
from playwright.sync_api import sync_playwright, expect

BASE = f"http://localhost:{os.environ.get('APP_PORT', '3016')}"
QUEUE_KEY = 'brick-label-studio.queue.v1'
SETTINGS_KEY = 'brick-label-studio.settings.v1'


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        page = browser.new_page(accept_downloads=True, viewport={'width': 1440, 'height': 1000})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(BASE)
        page.wait_for_load_state('networkidle')
        page.evaluate("""() => {
            localStorage.setItem('brick-label-studio.queue.v1', JSON.stringify([
                {uid:'backup-row',partId:'3001',qty:3,name:'My Brick',number:'MY-3001'}]));
            const key = 'brick-label-studio.settings.v1';
            const settings = JSON.parse(localStorage.getItem(key));
            localStorage.setItem(key, JSON.stringify({...settings,output:'letter',showBarcode:true,numberUnderline:true}));
        }""")
        page.reload()
        group = page.get_by_role('group', name='Label backup', exact=True)
        with page.expect_download() as event:
            group.get_by_role('button', name='Download Backup').click()
        downloaded = event.value
        assert downloaded.suggested_filename.endswith('.json')
        with open(downloaded.path(), 'rb') as file:
            data = file.read()
        backup = json.loads(data)
        assert backup['format'] == 'brick-label-studio'
        assert backup['queue'][0]['name'] == 'My Brick'
        assert backup['queue'][0]['qty'] == 3
        assert backup['settings']['numberUnderline'] is True
        assert backup['settings']['output'] == 'letter'
        page.get_by_role('button', name='Clear All', exact=True).click()
        upload = group.get_by_label('Import JSON backup')
        # Cancellation never replaces the existing queue.
        page.once('dialog', lambda dialog: dialog.dismiss())
        upload.set_input_files({'name': 'backup.json', 'mimeType': 'application/json', 'buffer': data})
        page.wait_for_timeout(300)
        assert page.evaluate(f"JSON.parse(localStorage.getItem('{QUEUE_KEY}')).length") == 0
        # Invalid JSON surfaces a useful error without altering state.
        upload.set_input_files({'name': 'bad.json', 'mimeType': 'application/json', 'buffer': b'{broken'})
        expect(group.get_by_role('alert')).to_contain_text('not valid JSON')
        assert page.evaluate(f"JSON.parse(localStorage.getItem('{QUEUE_KEY}')).length") == 0
        page.once('dialog', lambda dialog: dialog.accept())
        upload.set_input_files({'name': 'backup.json', 'mimeType': 'application/json', 'buffer': data})
        expect(group.get_by_role('status')).to_contain_text('Imported 3 labels')
        page.reload()
        page.wait_for_load_state('networkidle')
        queue = page.evaluate(f"JSON.parse(localStorage.getItem('{QUEUE_KEY}'))")
        settings = page.evaluate(f"JSON.parse(localStorage.getItem('{SETTINGS_KEY}'))")
        assert queue[0]['name'] == 'My Brick' and queue[0]['qty'] == 3
        assert settings['output'] == 'letter' and settings['showBarcode'] is True
        page.set_viewport_size({'width': 390, 'height': 844})
        page.get_by_role('radio', name='Labels to Print', exact=False).click()
        expect(group.get_by_role('button', name='Import Backup')).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors, errors
        # A signed-in user can restore artwork without overwriting existing IDs.
        from browser_stats_content import FakeApi, admin_member
        from PIL import Image
        import base64
        import io
        image = io.BytesIO()
        Image.new('RGB', (4, 4), 'black').save(image, format='JPEG')
        jpeg = 'data:image/jpeg;base64,' + base64.b64encode(image.getvalue()).decode()
        backup['artwork'] = [{'id': 'custom-backup', 'name': 'Backup Art', 'fileName': 'art.jpg',
                              'src': jpeg, 'print': jpeg, 'w': 4, 'h': 4}]
        backup['queue'] = [{'uid': 'art-row', 'partId': 'custom-backup', 'qty': 2}]
        art_file = {'name': 'art.json', 'mimeType': 'application/json', 'buffer': json.dumps(backup).encode()}
        upload.set_input_files(art_file)
        expect(group.get_by_role('alert')).to_contain_text('Sign in')
        context = browser.new_context(viewport={'width': 1440, 'height': 1000})
        api = FakeApi(admin_member())
        api.install(context)
        member_page = context.new_page()
        member_page.goto(BASE)
        member_page.wait_for_load_state('networkidle')
        member_group = member_page.get_by_role('group', name='Label backup', exact=True)
        for _ in range(2):
            member_page.once('dialog', lambda dialog: dialog.accept())
            member_group.get_by_label('Import JSON backup').set_input_files(art_file)
            expect(member_group.get_by_role('status')).to_contain_text('Imported 2 labels')
            member_page.wait_for_timeout(100)
        library = member_page.evaluate("JSON.parse(localStorage.getItem('brick-label-studio.custom-artwork.v1'))")
        assert len(library) == 1 and library[0]['id'] != 'custom-backup'
        restored = member_page.evaluate(f"JSON.parse(localStorage.getItem('{QUEUE_KEY}'))")
        assert restored[0]['partId'] == library[0]['id']
        with member_page.expect_download() as event:
            member_group.get_by_role('button', name='Download Backup').click()
        with open(event.value.path(), 'rb') as file:
            art_backup = json.load(file)
        assert art_backup['artwork'][0]['print'] == jpeg
        assert art_backup['queue'][0]['partId'] == art_backup['artwork'][0]['id']
        context.close()
        browser.close()
    print('browser_backup: OK')


if __name__ == '__main__':
    main()
