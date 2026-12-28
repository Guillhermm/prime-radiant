/**
 * Citation text shared by the pipeline (manifest) and the web app (About, CSV, PNG).
 * Acknowledgment wording verified 2026-11-14 on https://www.earthdata.nasa.gov/data/tools/firms.
 * Algorithm DOIs verified in Crossref (literature, gate V1). Product DOIs resolved on doi.org
 * 2026-12-08: MCD14ML to the FIRMS MCD14ML page; VNP14IMG.002 and VJ114IMG.002 to their
 * Earthdata catalog pages. The FIRMS VIIRS archive has no DOI of its own, so the upstream
 * swath products are named instead. Never cite the NRT DOIs (NRT_CITATION) for archive data.
 */

export const FIRMS_ACKNOWLEDGMENT =
  'We acknowledge the use of data and/or imagery from NASA\'s Fire Information for Resource ' +
  'Management System (FIRMS), part of NASA\'s Land, Atmosphere Near real-time Capability for ' +
  'Earth observations (LANCE) and NASA\'s Earth Science Data and Information System (ESDIS).';

export const PRODUCT_CITATION =
  'Products: MODIS Collection 6.1 active fire (Giglio et al. 2016, doi:10.1016/j.rse.2016.02.054); ' +
  'VIIRS 375 m active fire, S-NPP and NOAA-20 (Schroeder et al. 2014, doi:10.1016/j.rse.2013.12.008). ' +
  'Standard (archive) products: MODIS MCD14ML (doi:10.5067/FIRMS/MODIS/MCD14ML); the FIRMS VIIRS archive ' +
  '(VNP14IMGT, VJ114IMGT) has no DOI of its own, its upstream products are VNP14IMG ' +
  '(doi:10.5067/VIIRS/VNP14IMG.002) and VJ114IMG (doi:10.5067/VIIRS/VJ114IMG.002).';

export const CITATION = `${FIRMS_ACKNOWLEDGMENT} ${PRODUCT_CITATION}`;

// Manifests built before 2026-12-08 end with this sentence; the app shows the current product DOIs instead.
const LEGACY_PRODUCTS = /Products: MODIS Collection 6\.1 .*no product DOI found for them\./;

/** A manifest citation with the pre-DOI product sentence replaced by PRODUCT_CITATION; other text unchanged. */
export const currentCitation = (text) => (typeof text === 'string' ? text.replace(LEGACY_PRODUCTS, PRODUCT_CITATION) : text);

/** Where the method and the license notices live; neither file is deployed with the app. */
export const REPO_URL = 'https://github.com/Guillhermm/prime-radiant';
export const ISSUES_URL = `${REPO_URL}/issues`;
export const METHOD_URL = `${REPO_URL}/blob/main/docs/method.md`;
export const NOTICE_URL = `${REPO_URL}/blob/main/NOTICE`;

/** Zenodo concept DOI: resolves to the newest archived release of the app (CITATION.cff). Checked on doi.org 2026-12-09. */
export const SOFTWARE_DOI = '10.5281/zenodo.25025957';
export const SOFTWARE_DOI_URL = `https://doi.org/${SOFTWARE_DOI}`;
export const SOFTWARE_CITATION = `Zeni, G. A., and Melo, K. (2026). Prime Radiant: harmonized MODIS and VIIRS active-fire calendars. Zenodo. doi:${SOFTWARE_DOI}`;

export const NATURAL_EARTH_CREDIT = 'Boundaries: Natural Earth (public domain).';
