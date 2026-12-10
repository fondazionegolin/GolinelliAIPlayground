from app.services import vibe_api_catalog as catalog


def _messages(content: str, path: str = "src/Map.tsx"):
    return [m for _, _, m in catalog.issues([{"path": path, "content": content}])]


def test_external_map_libraries_are_rejected():
    assert _messages("import { MapContainer } from 'react-leaflet'\n")
    assert _messages("import L from 'leaflet'\n")
    assert _messages("const url = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'\n")


def test_platform_map_is_allowed():
    assert _messages("const map = window.GolinelliAI.map(el, {center: [45, 9], zoom: 13})\n") == []
    assert "map" in catalog.CATALOG


def test_device_apis_registered_and_direct_access_rejected():
    ok = "await GolinelliAI.permissions.request(['geo']); GolinelliAI.geo.watch(p => 1); GolinelliAI.sensors.orientation.watch(o => 1); GolinelliAI.camera.attach(c, {})\n"
    assert _messages(ok) == []
    assert _messages("navigator.geolocation.getCurrentPosition(cb)\n")
    assert _messages("window.addEventListener('deviceorientation', h)\n")
    assert catalog.issues([{"path": "src/A.tsx", "content": "navigator.mediaDevices.getUserMedia({video:true})\n"}], platform=True)
