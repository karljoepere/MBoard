"""Local, read-only BMW CarData smoke test. No tokens are written to disk."""
import base64
import hashlib
import json
import secrets
import ssl
import time
import webbrowser
from datetime import datetime, timezone
from pathlib import Path

import certifi
import requests
import paho.mqtt.client as mqtt

AUTH = 'https://customer.bmwgroup.com/gcdm/oauth'
API = 'https://api-cardata.bmwgroup.com'
HOST = 'customer.streaming-cardata.bmwgroup.com'
PORT = 9000
LOG = Path(__file__).resolve().with_name('bmw_telemetry.jsonl')


def post(path, data):
    return requests.post(AUTH + path, data=data, headers={'Accept': 'application/json'}, timeout=25)


def authenticate(client_id):
    verifier = secrets.token_urlsafe(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode('ascii')).digest()).decode('ascii').rstrip('=')
    response = post('/device/code', {
        'client_id': client_id, 'response_type': 'device_code',
        'scope': 'authenticate_user openid cardata:streaming:read cardata:api:read',
        'code_challenge': challenge, 'code_challenge_method': 'S256',
    })
    if not response.ok:
        raise RuntimeError(f'Device code request failed: HTTP {response.status_code}')
    device = response.json()
    interval = max(1, int(device.get('interval', 5)))
    deadline = time.monotonic() + int(device['expires_in'])
    url = device.get('verification_uri_complete') or device['verification_uri']
    print('\nOpen the BMW authorization page and confirm access.')
    print('Your one-time code (do not share):', device['user_code'])
    print('BMW authorization page:', device['verification_uri'])
    webbrowser.open(url)
    print('Waiting for BMW authorization...')
    while time.monotonic() + interval < deadline:
        time.sleep(interval)
        response = post('/token', {
            'client_id': client_id,
            'device_code': device['device_code'],
            'grant_type': 'urn:ietf:params:oauth:grant-type:device_code',
            'code_verifier': verifier,
        })
        body = response.json()
        if response.ok and body.get('access_token') and body.get('id_token'):
            print('OK - BMW authorization successful. Tokens kept in memory only.')
            return body
        error = body.get('error', 'unknown_error')
        if error == 'authorization_pending':
            continue
        if error == 'slow_down':
            interval += 5
            continue
        raise RuntimeError(f'Token request failed: HTTP {response.status_code}, {error}')
    raise RuntimeError('Authorization code expired. Run the script again.')


def rest_test(token, vin):
    try:
        r = requests.get(API + '/customers/vehicles/mappings', headers={
            'Authorization': 'Bearer ' + token,
            'x-version': 'v1', 'Accept': 'application/json',
        }, timeout=25)
        print(f'REST vehicle mappings: HTTP {r.status_code}')
        if r.ok:
            found = vin in json.dumps(r.json()).upper()
            print('OK - REST API reachable. Entered VIN found in mappings.' if found else 'REST response received; entered VIN not found in mappings.')
        else:
            print('REST mapping check failed; continuing with separate MQTT test.')
    except (requests.RequestException, ValueError) as exc:
        print('REST check failed:', type(exc).__name__, '- continuing with MQTT.')


def stream(tokens, username, vin):
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id='mboard-' + secrets.token_hex(6), protocol=mqtt.MQTTv5, reconnect_on_failure=False)
    client.username_pw_set(username, tokens['id_token'])
    context = ssl.create_default_context(cafile=certifi.where())
    client.tls_set_context(context)
    topic = username + '/' + vin
    state = {'stop': False, 'subscribed': False, 'count': 0}

    def on_connect(c, userdata, flags, reason_code, properties):
        print('MQTT connection:', reason_code)
        if reason_code.is_failure:
            state['stop'] = True
            return
        result, _ = c.subscribe(topic, qos=0)
        if result != mqtt.MQTT_ERR_SUCCESS:
            print('Subscription request failed:', result)
            state['stop'] = True

    def on_subscribe(c, userdata, mid, reason_codes, properties):
        if not reason_codes or any(rc.is_failure for rc in reason_codes):
            print('MQTT subscription rejected:', reason_codes)
            state['stop'] = True
            return
        state['subscribed'] = True
        print('OK - MQTT subscription active. Waiting for vehicle updates. Ctrl+C to stop.')

    def on_message(c, userdata, message):
        timestamp = datetime.now(timezone.utc).isoformat()
        raw = message.payload.decode('utf-8', errors='replace')
        try:
            data = json.loads(raw)
        except ValueError:
            data = raw
        with LOG.open('a', encoding='utf-8') as f:
            f.write(json.dumps({'received_at': timestamp, 'payload': data}, ensure_ascii=False) + '\n')
        state['count'] += 1
        print(f'\nVehicle message #{state["count"]} received at {timestamp}')
        print(json.dumps(data, indent=2, ensure_ascii=True))

    def on_disconnect(c, userdata, flags, reason_code, properties):
        print('MQTT disconnected:', reason_code)
        state['stop'] = True

    client.on_connect = on_connect
    client.on_subscribe = on_subscribe
    client.on_message = on_message
    client.on_disconnect = on_disconnect
    print('\nConnecting to BMW MQTT over TLS...')
    client.connect(HOST, PORT, keepalive=60)
    start = time.monotonic()
    deadline = start + min(3000, max(0, int(tokens.get('expires_in', 3600)) - 120))
    try:
        while not state['stop'] and time.monotonic() < deadline:
            rc = client.loop(timeout=1.0)
            if rc != mqtt.MQTT_ERR_SUCCESS:
                print('MQTT network loop ended:', mqtt.error_string(rc))
                break
            if not state['subscribed'] and time.monotonic() - start > 30:
                print('MQTT subscription confirmation timed out.')
                break
    finally:
        client.disconnect()
        print(f'\nMessages received: {state["count"]}')
        if state['count']:
            print('Local telemetry file:', LOG)
        print('No authentication tokens were saved. Test finished.')


def main():
    print('MBoard - BMW CarData local connection test')
    client_id = input('BMW CarData Client ID: ').strip()
    username = input('BMW stream Username (GCID): ').strip()
    vin = input('BMW stream Topic (VIN): ').strip().upper()
    if not client_id or not username or len(vin) != 17:
        raise RuntimeError('Please check the Client ID, stream Username and 17-character VIN.')
    tokens = authenticate(client_id)
    rest_test(tokens['access_token'], vin)
    stream(tokens, username, vin)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\nTest stopped by user.')
    except (RuntimeError, OSError, requests.RequestException, ValueError) as exc:
        print('Test failed:', type(exc).__name__, str(exc))
