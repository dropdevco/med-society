import { useEffect, useRef } from 'react';
import { importLibrary } from '@googlemaps/js-api-loader';
import { MAPS_API_KEY } from '../../lib/googleMaps';
import { darkMapStyles, lightMapStyles } from '../map/mapStyles';
import type { Place } from '../../lib/tripPlaces';

/** How far past the outermost place the map can be dragged, in degrees (about 5 km). */
const PAN_MARGIN = 0.05;

const COLOR: Record<Place['kind'], string> = {
    visit: '#0f6b52', hotel: '#f2862c', flight: '#4d9fe0', airport: '#4d9fe0', border: '#8a8f98',
    crossing: '#c9a24a', ride: '#c9a24a', activity: '#d96aa7', meal: '#d96aa7', note: '#8a8f98',
};

/**
 * A trip's places on one map, in our colours and with our key. Like every map
 * on the site it stays on the city: it can't be dragged or zoomed out past the
 * trip's places plus a margin (memory: maps locked to the city). The page only
 * mounts it when the traveller asks, because Google bills per map load.
 */
export function TripMap({ places, label }: { places: Place[]; label: string }) {
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!MAPS_API_KEY || !ref.current || !places.length) return;
        let live = true;
        const markers: google.maps.Marker[] = [];
        (async () => {
            try {
                const { Map } = await importLibrary('maps');
                await importLibrary('marker');
                if (!live || !ref.current) return;
                const dark = document.documentElement.getAttribute('data-theme') === 'dark';
                const bounds = new google.maps.LatLngBounds();
                places.forEach((p) => bounds.extend(p));
                const ne = bounds.getNorthEast();
                const sw = bounds.getSouthWest();
                const map = new Map(ref.current, {
                    center: bounds.getCenter(), zoom: 12, minZoom: 10,
                    streetViewControl: false, mapTypeControl: false, fullscreenControl: false, clickableIcons: false,
                    styles: dark ? darkMapStyles : lightMapStyles,
                    restriction: {
                        latLngBounds: { north: ne.lat() + PAN_MARGIN, south: sw.lat() - PAN_MARGIN, east: ne.lng() + PAN_MARGIN, west: sw.lng() - PAN_MARGIN },
                        strictBounds: false,
                    },
                });
                for (const p of places) {
                    const landmark = p.kind === 'border' || p.kind === 'airport';
                    markers.push(new google.maps.Marker({
                        map, position: p, title: p.label,
                        icon: { path: google.maps.SymbolPath.CIRCLE, scale: landmark ? 6 : 9, fillColor: COLOR[p.kind], fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2.5 },
                        zIndex: landmark ? 1 : 2,
                    }));
                }
                if (places.length > 1) map.fitBounds(bounds, 48);
            } catch (err) {
                console.error('[TripMap] Maps init error:', err);
            }
        })();
        return () => { live = false; markers.forEach((m) => m.setMap(null)); };
    }, [places]);

    if (!MAPS_API_KEY) return null;
    return <div className="ms-mytrip-map" role="region" aria-label={label}><div ref={ref} style={{ width: '100%', height: '100%' }} /></div>;
}
