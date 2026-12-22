import { useEffect, useRef, useState } from 'react';
import { importLibrary } from '@googlemaps/js-api-loader';
import { MAPS_API_KEY } from '../../lib/googleMaps';
import { REGIONS, regionOf } from '../../utils/region';
import { PIN_MARGIN, inArea, parsePin, pinText, roundPin, type Pin } from '../../lib/listingCorrectionRules';
import { darkMapStyles, lightMapStyles } from '../map/mapStyles';
import { placePin } from '../map/pins';

/**
 * Moving a listing's map pin: drag it, click the map, or paste coordinates or a Google Maps
 * link. The text field works alone, so a pin can be fixed when the map cannot be drawn, and
 * by keyboard. Like every map here it stays inside the area the listing is in.
 */
export function PinEditor({ pin, onChange, name }: { pin: Pin; onChange: (p: Pin) => void; name: string }) {
    const box = useRef<HTMLDivElement>(null);
    const drawn = useRef<{ map: google.maps.Map; marker: google.maps.Marker } | null>(null);
    const [ready, setReady] = useState(false);
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    const start = useRef(pin);
    const change = useRef(onChange);
    useEffect(() => { change.current = onChange; });

    useEffect(() => {
        if (!MAPS_API_KEY || !box.current) return;
        let live = true;
        (async () => {
            try {
                const { Map } = await importLibrary('maps');
                await importLibrary('marker');
                if (!live || !box.current || drawn.current) return;
                const at = start.current;
                const area = REGIONS[regionOf(at.lng) ?? 'sandiego-tijuana'];
                const dark = document.documentElement.getAttribute('data-theme') === 'dark';
                const map = new Map(box.current, {
                    center: inArea(at) ? at : area.center, zoom: inArea(at) ? 17 : area.zoom, minZoom: 10,
                    zoomControl: true, streetViewControl: false, mapTypeControl: false, fullscreenControl: false,
                    styles: dark ? darkMapStyles : lightMapStyles, draggableCursor: 'crosshair',
                    restriction: {
                        latLngBounds: { north: area.bounds.north + PIN_MARGIN, south: area.bounds.south - PIN_MARGIN, east: area.bounds.east + PIN_MARGIN, west: area.bounds.west - PIN_MARGIN },
                        strictBounds: false,
                    },
                });
                const marker = new google.maps.Marker({ map, position: at, title: name, icon: placePin('clinic', 'dark'), draggable: true });
                const place = (p: google.maps.LatLng | null | undefined) => {
                    if (!p) return;
                    setText(''); setError(null);
                    change.current(roundPin({ lat: p.lat(), lng: p.lng() }));
                };
                marker.addListener('dragend', () => place(marker.getPosition()));
                map.addListener('click', (e: google.maps.MapMouseEvent) => place(e.latLng));
                drawn.current = { map, marker };
                setReady(true);
            } catch (err) {
                console.error('[PinEditor] Maps init error:', err);
            }
        })();
        return () => { live = false; };
    }, [name]);

    useEffect(() => {
        const d = drawn.current;
        if (!d) return;
        d.marker.setPosition(pin);
        if (!d.map.getBounds()?.contains(pin)) d.map.panTo(pin);
    }, [pin, ready]);

    const paste = (value: string) => {
        setText(value);
        if (!value.trim()) { setError(null); return; }
        const r = parsePin(value);
        if ('error' in r) { setError(r.error); return; }
        setError(null);
        onChange(roundPin(r.pin));
    };

    return (
        <div className="adm-pin">
            {MAPS_API_KEY && <div className="adm-pin-map"><div ref={box} style={{ width: '100%', height: '100%' }} role="region" aria-label={`Map of ${name}`} /></div>}
            <p className="adm-pin-at">
                {MAPS_API_KEY ? 'Drag the pin or click the right spot. ' : ''}Now at {pinText(pin)}.{' '}
                <a href={`https://www.google.com/maps/search/?api=1&query=${pin.lat},${pin.lng}`} target="_blank" rel="noreferrer">See this spot on Google Maps</a>
            </p>
            <label className="adm-field">
                <span>Or paste coordinates or a Google Maps link</span>
                <input className="adm-input" value={text} onChange={(e) => paste(e.target.value)} placeholder="32.5290, -117.0190"
                    aria-invalid={error !== null} aria-describedby={error ? 'adm-pin-err' : undefined} />
            </label>
            {error && <p id="adm-pin-err" className="adm-err" role="alert">{error}</p>}
        </div>
    );
}
