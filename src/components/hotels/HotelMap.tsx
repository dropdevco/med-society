import { useEffect, useRef } from 'react';
import { importLibrary } from '@googlemaps/js-api-loader';
import { MAPS_API_KEY } from '../../lib/googleMaps';
import { darkMapStyles, lightMapStyles } from '../map/mapStyles';
import type { Hotel } from '../../types/hotel';

interface Props {
    hotels: Hotel[];
    center: { lat: number; lng: number };
    /** The provider the list was opened from, drawn as a distinct pin. */
    origin?: { lat: number; lng: number; name: string } | null;
}

/** How far past the outermost hotel the map can be dragged, in degrees (about 5 km). */
const PAN_MARGIN = 0.05;

/**
 * A map of the hotels in the list, in our own colours (mapStyles) and with our
 * Maps key (VITE_GOOGLE_MAPS_API_KEY). It stays on the city being looked at:
 * it cannot be dragged or zoomed out to anywhere else. Renders nothing without
 * a key.
 */
export function HotelMap({ hotels, center, origin }: Props) {
    const ref = useRef<HTMLDivElement>(null);
    const mapRef = useRef<google.maps.Map | null>(null);
    const markers = useRef<google.maps.Marker[]>([]);

    useEffect(() => {
        if (!MAPS_API_KEY || !ref.current) return;
        let live = true;
        (async () => {
            try {
                const { Map } = await importLibrary('maps');
                await importLibrary('marker');
                if (!live || !ref.current) return;
                if (!mapRef.current) {
                    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
                    mapRef.current = new Map(ref.current, {
                        center, zoom: 13, streetViewControl: false, mapTypeControl: false,
                        fullscreenControl: false, clickableIcons: false,
                        styles: dark ? darkMapStyles : lightMapStyles,
                    });
                }
                const map = mapRef.current;
                markers.current.forEach((m) => m.setMap(null));
                const dot = (fillColor: string, scale: number) => ({ path: google.maps.SymbolPath.CIRCLE, scale, fillColor, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2.5 });
                markers.current = hotels.map((h) => new google.maps.Marker({ map, position: { lat: h.lat, lng: h.lng }, title: h.name, icon: dot('#0f6b52', 9) }));
                const bounds = new google.maps.LatLngBounds();
                hotels.forEach((h) => bounds.extend({ lat: h.lat, lng: h.lng }));
                if (origin) {
                    markers.current.push(new google.maps.Marker({
                        map, position: origin, title: origin.name,
                        icon: dot('#e11d48', 8),
                    }));
                    bounds.extend(origin);
                }
                // The city on show: the listed hotels (and the clinic) plus a margin.
                const area = bounds.isEmpty() ? new google.maps.LatLngBounds(center, center) : bounds;
                const ne = area.getNorthEast();
                const sw = area.getSouthWest();
                map.setOptions({
                    minZoom: 11,
                    restriction: {
                        latLngBounds: { north: ne.lat() + PAN_MARGIN, south: sw.lat() - PAN_MARGIN, east: ne.lng() + PAN_MARGIN, west: sw.lng() - PAN_MARGIN },
                        strictBounds: false,
                    },
                });
                if (!bounds.isEmpty() && (hotels.length + (origin ? 1 : 0)) > 1) map.fitBounds(bounds, 48);
                else map.setCenter(origin ?? (hotels[0] ? { lat: hotels[0].lat, lng: hotels[0].lng } : center));
            } catch (err) {
                console.error('[HotelMap] Maps init error:', err);
            }
        })();
        return () => { live = false; };
        // center only matters for the first frame
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hotels, origin]);

    if (!MAPS_API_KEY) return null;
    // Google sets inline `position: relative` on the div it draws into, so the
    // sticky positioning lives on a wrapper it never touches.
    return (
        <div className="ms-hotels-map" role="region" aria-label="Map">
            <div ref={ref} style={{ width: '100%', height: '100%' }} />
        </div>
    );
}
