"""BMW CarData diagnostic test. Optional creation of one API container. No tokens written to disk."""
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


def rest_snapshot(token, vin):
    headers = {'Authorization': 'Bearer ' + token, 'x-version': 'v1', 'Accept': 'application/json'}
    descriptors = [
        'vehicle.vehicle.travelledDistance',
        'vehicle.drivetrain.fuelSystem.remainingFuel',
        'vehicle.drivetrain.fuelSystem.level',
        'vehicle.drivetrain.lastRemainingRange',
        'vehicle.electricalSystem.battery.voltage',
        'vehicle.electricalSystem.battery.stateOfCharge',
        'vehicle.status.serviceDistance.next',
    ]
    name = 'MBoardTest'
    def call(method, path, **kwargs):
        r = requests.request(method, API + path, headers=headers, timeout=25, **kwargs)
        print(f'REST {method} {path.split("/")[-1]}: HTTP {r.status_code}', flush=True)
        if not r.ok:
            try:
                error = r.json()
                print('BMW error:', error.get('exveErrorId'), error.get('exveErrorMsg'))
            except (ValueError, AttributeError):
                pass
            return None
        return r.json() if r.content else {}
    def find_container(body):
        rows = body if isinstance(body, list) else body.get('containers', [])
        return next((x.get('containerId') for x in rows if x.get('name') == name and x.get('state', 'ACTIVE') == 'ACTIVE' and x.get('containerId')), None)
    try:
        body = call('GET', '/customers/containers')
        if body is None:
            return
        cid = find_container(body)
        if not cid:
            if input('Create one BMW API test container for mileage/fuel/battery? [y/N]: ').strip().lower() != 'y':
                print('REST snapshot skipped.')
                return
            result = call('POST', '/customers/containers', json={
                'name': name, 'purpose': 'Personal vehicle telemetry test', 'technicalDescriptors': descriptors})
            if result is None:
                return
            cid = result.get('containerId') if isinstance(result, dict) else None
            if not cid:
                body = call('GET', '/customers/containers')
                cid = find_container(body) if body is not None else None
        if not cid:
            print('Container ID unavailable. Snapshot skipped; MQTT test continues.')
            return
        data = call('GET', f'/customers/vehicles/{vin}/telematicData', params={'containerId': cid})
        if data is not None:
            path = LOG.with_name('bmw_rest_snapshot.json')
            path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding='utf-8')
            print('REST snapshot saved:', path)
            print(json.dumps(data, indent=2, ensure_ascii=True))
    except (requests.RequestException, ValueError, TypeError, AttributeError, OSError) as exc:
        print('REST snapshot error:', type(exc).__name__, '- MQTT test continues.')


def stream(tokens, username, vin, issued_at):
    total = 0
    deadline = min(issued_at + int(tokens.get('expires_in', 3600)) - 120, time.monotonic() + 2700)
    for attempt in range(1, 4):
        if time.monotonic() >= deadline:
            break
        state = {'stop': False, 'subscribed': False, 'count': 0, 'rejected': False}
        start = time.monotonic()
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id='mboard-' + secrets.token_hex(6), protocol=mqtt.MQTTv5, reconnect_on_failure=False)
        client.username_pw_set(username, tokens['id_token'])
        client.tls_set_context(ssl.create_default_context(cafile=certifi.where()))
        def say(*args):
            print(datetime.now(timezone.utc).isoformat(timespec='seconds'), f'(+{time.monotonic()-start:.1f}s)', *args, flush=True)
        def on_connect(c, userdata, flags, reason_code, properties):
            say('MQTT connection:', reason_code, 'code:', reason_code.value)
            if reason_code.is_failure:
                state.update(stop=True, rejected=True)
                return
            say('Server keepalive:', getattr(properties, 'ServerKeepAlive', None))
            rc, _ = c.subscribe(username + '/' + vin, qos=0)
            if rc != mqtt.MQTT_ERR_SUCCESS:
                say('Subscription request failed:', rc)
                state.update(stop=True, rejected=True)
        def on_subscribe(c, userdata, mid, reason_codes, properties):
            if not reason_codes or any(rc.is_failure for rc in reason_codes):
                say('Subscription rejected:', reason_codes)
                state.update(stop=True, rejected=True)
                return
            state['subscribed'] = True
            say('Subscription active. Waiting for updates. Ctrl+C to stop.')
        def on_message(c, userdata, msg):
            raw = msg.payload.decode('utf-8', errors='replace')
            try:
                data = json.loads(raw)
            except ValueError:
                data = raw
            with LOG.open('a', encoding='utf-8') as f:
                f.write(json.dumps({'received_at': datetime.now(timezone.utc).isoformat(), 'payload': data}, ensure_ascii=False) + '\n')
            state['count'] += 1
            say('Vehicle message received:', state['count'])
            print(json.dumps(data, indent=2, ensure_ascii=True), flush=True)
        def on_disconnect(c, userdata, flags, reason_code, properties):
            say('MQTT disconnected:', reason_code, 'code:', reason_code.value,
                'server DISCONNECT packet:', flags.is_disconnect_packet_from_server)
            state['stop'] = True
        def on_log(c, userdata, level, buf):
            # Only print safe protocol heartbeat events, never credentials.
            if 'PINGREQ' in buf or 'PINGRESP' in buf:
                say(buf)
        client.on_connect = on_connect
        client.on_subscribe = on_subscribe
        client.on_message = on_message
        client.on_disconnect = on_disconnect
        client.on_log = on_log
        try:
            say(f'MQTT attempt {attempt}/3; MQTT 5, TLS, keepalive 30s')
            client.connect(HOST, PORT, keepalive=30)
            heartbeat = time.monotonic() + 60
            while not state['stop'] and time.monotonic() < deadline:
                rc = client.loop(timeout=1.0)
                if rc != mqtt.MQTT_ERR_SUCCESS:
                    say('Network loop:', mqtt.error_string(rc))
                    break
                if not state['subscribed'] and time.monotonic() - start > 30:
                    say('Subscription confirmation timeout')
                    break
                if time.monotonic() >= heartbeat:
                    say('Listening; messages on this connection:', state['count'])
                    heartbeat = time.monotonic() + 60
        except KeyboardInterrupt:
            say('Stopped by user.')
            return
        except OSError as exc:
            say('Connection error:', type(exc).__name__)
        finally:
            client.disconnect()
            total += state['count']
            say('Total messages received:', total)
        if state['rejected'] or attempt == 3 or time.monotonic() + 65 >= deadline:
            break
        say('Connection ended. Retrying in 65 seconds (BMW connection rate policy).')
        time.sleep(65)
    print('Test finished. No authentication tokens were saved.')


def main():
    print('MBoard - BMW CarData diagnostic test v2')
    client_id = input('BMW CarData Client ID: ').strip()
    username = input('BMW stream Username (GCID): ').strip()
    vin = input('BMW stream Topic (VIN): ').strip().upper()
    if not client_id or not username or len(vin) != 17:
        raise RuntimeError('Please check the Client ID, stream Username and 17-character VIN.')
    tokens = authenticate(client_id)
    issued_at = time.monotonic()
    rest_test(tokens['access_token'], vin)
    rest_snapshot(tokens['access_token'], vin)
    stream(tokens, username, vin, issued_at)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\nTest stopped by user.')
    except (RuntimeError, OSError, requests.RequestException, ValueError) as exc:
        print('Test failed:', type(exc).__name__, str(exc))
