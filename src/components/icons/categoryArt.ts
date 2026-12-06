/**
 * The 3D category icons (256px WebP renders, transparent background).
 *
 * These are pictures, not glyphs: they are shown large (64px and up) on the
 * category rail and the homepage tabs. Small inline spots (filter chips, search
 * suggestions, no-photo covers) keep the line icons in Icons.tsx, where a
 * render would be a smudge.
 */
import aesthetician from '../../assets/icons3d/aesthetician.webp';
import cardiology from '../../assets/icons3d/cardiology.webp';
import dentist from '../../assets/icons3d/dentist.webp';
import ent from '../../assets/icons3d/ent.webp';
import massage from '../../assets/icons3d/massage.webp';
import mentalHealth from '../../assets/icons3d/mental-health.webp';
import neurology from '../../assets/icons3d/neurology.webp';
import obgyn from '../../assets/icons3d/obgyn.webp';
import orthopedics from '../../assets/icons3d/orthopedics.webp';
import pediatrics from '../../assets/icons3d/pediatrics.webp';
import pharmacy from '../../assets/icons3d/pharmacy.webp';
import physicalTherapy from '../../assets/icons3d/physical-therapy.webp';
import plasticSurgery from '../../assets/icons3d/plastic-surgery.webp';
import primaryCare from '../../assets/icons3d/primary-care.webp';
import tabClinics from '../../assets/icons3d/tab-clinics.webp';
import tabFlights from '../../assets/icons3d/tab-flights.webp';
import tabHotels from '../../assets/icons3d/tab-hotels.webp';
import telehealth from '../../assets/icons3d/telehealth.webp';
import urgentCare from '../../assets/icons3d/urgent-care.webp';
import vision from '../../assets/icons3d/vision.webp';
import type { Specialty } from '../../types/provider';

/** Gastroenterology, thoracic, bariatric and general surgery have no render yet; callers fall back to the line icon. */
export const SPECIALTY_ART: Partial<Record<Specialty, string>> = {
    dentist,
    // Folded into Dentist (same as the line icons).
    orthodontist: dentist,
    plastic_surgery: plasticSurgery,
    aesthetician,
    obgyn,
    physical_therapy: physicalTherapy,
    massage,
    optometry: vision,
    general: primaryCare,
    pediatrics,
    cardiology,
    urgent_care: urgentCare,
    mental_health: mentalHealth,
    pharmacy,
    telehealth,
    neurology,
    otolaryngology: ent,
    orthopedics,
};

export const TAB_ART = { care: tabClinics, hotels: tabHotels, flights: tabFlights } as const;
