/**
 * The 3D icons (256px WebP renders, transparent background).
 *
 * Rule: every specialty icon is a 3D render, wherever it appears (category
 * rail, filter chips, search suggestions, cards, covers). Never a line drawing.
 * SPECIALTY_ART is typed as a complete record, so adding a Specialty without a
 * render fails the build. Renders that are not from the original set are made
 * by scripts/icons3d/render.py.
 */
import aesthetician from '../../assets/icons3d/aesthetician.webp';
import bariatricSurgery from '../../assets/icons3d/bariatric-surgery.webp';
import cardiology from '../../assets/icons3d/cardiology.webp';
import dentist from '../../assets/icons3d/dentist.webp';
import ent from '../../assets/icons3d/ent.webp';
import gastroenterology from '../../assets/icons3d/gastroenterology.webp';
import generalSurgery from '../../assets/icons3d/general-surgery.webp';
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
import thoracicPulmonology from '../../assets/icons3d/thoracic-pulmonology.webp';
import telehealth from '../../assets/icons3d/telehealth.webp';
import urgentCare from '../../assets/icons3d/urgent-care.webp';
import vision from '../../assets/icons3d/vision.webp';
import type { Specialty } from '../../types/provider';

export const SPECIALTY_ART: Record<Specialty, string> = {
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
    gastroenterology,
    thoracic_pulmonology: thoracicPulmonology,
    bariatric_surgery: bariatricSurgery,
    general_surgery: generalSurgery,
};

export const TAB_ART = { care: tabClinics, hotels: tabHotels, flights: tabFlights } as const;
