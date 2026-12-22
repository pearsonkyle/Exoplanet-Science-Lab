// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// The common fields every catalogue plug-in maps its columns onto, in ESL units:
// periods, times and durations in days (times are JD, normally BJD_TDB as the catalogue gives them), depth as a
// fraction, planet mass and radius in Jupiter units, stellar ones in solar units, a in au, angles in degrees,
// K in m/s, temperatures in K, distance in pc. Display units are a matter for the page.

/** key -> { label, unit, group, kind: 'num' | 'str' | 'bool', desc } */
export const FIELDS = {
  name: { label: 'Planet', kind: 'str', group: 'Identity', desc: 'Planet or candidate name' },
  host: { label: 'Host', kind: 'str', group: 'Identity', desc: 'Host star' },
  status: { label: 'Status', kind: 'str', group: 'Identity', desc: 'Confirmed, candidate, false positive' },
  method: { label: 'Method', kind: 'str', group: 'Identity', desc: 'Discovery method' },
  facility: { label: 'Facility', kind: 'str', group: 'Identity', desc: 'Discovery facility' },
  year: { label: 'Year', kind: 'num', group: 'Identity', desc: 'Year of discovery' },
  transit: { label: 'Transits', kind: 'bool', group: 'Identity', desc: 'The catalogue lists transits of this planet' },
  per: { label: 'Period', unit: 'd', kind: 'num', group: 'Orbit', desc: 'Orbital period' },
  tmid: { label: 'T mid', unit: 'JD', kind: 'num', group: 'Orbit', desc: 'Reference mid-transit time (inferior conjunction)' },
  drift: { label: 'σ(T) now', unit: 'min', kind: 'num', group: 'Orbit', desc: 'Uncertainty of the predicted mid-transit time today: sqrt(σ_T0² + (N σ_P)²)' },
  t14: { label: 'Duration', unit: 'd', kind: 'num', group: 'Transit', desc: 'Transit duration, first to fourth contact' },
  depth: { label: 'Depth', unit: '', kind: 'num', group: 'Transit', desc: 'Transit depth as a fraction of the stellar flux' },
  rprs: { label: 'Rp/R★', kind: 'num', group: 'Transit', desc: 'Planet-to-star radius ratio' },
  ars: { label: 'a/R★', kind: 'num', group: 'Transit', desc: 'Semi-major axis in stellar radii' },
  b: { label: 'b', kind: 'num', group: 'Transit', desc: 'Impact parameter' },
  inc: { label: 'i', unit: 'deg', kind: 'num', group: 'Orbit', desc: 'Orbital inclination' },
  ecc: { label: 'e', kind: 'num', group: 'Orbit', desc: 'Eccentricity' },
  omega: { label: 'ω', unit: 'deg', kind: 'num', group: 'Orbit', desc: 'Argument of periastron' },
  a: { label: 'a', unit: 'au', kind: 'num', group: 'Orbit', desc: 'Semi-major axis' },
  K: { label: 'K', unit: 'm/s', kind: 'num', group: 'Planet', desc: 'Radial-velocity semi-amplitude of the star' },
  mass: { label: 'Mass', unit: 'Mjup', kind: 'num', group: 'Planet', desc: 'Planet mass (or M sin i: see mass kind)' },
  massKind: { label: 'Mass kind', kind: 'str', group: 'Planet', desc: 'Mass, Msini, or how the mass was obtained' },
  rp: { label: 'Radius', unit: 'Rjup', kind: 'num', group: 'Planet', desc: 'Planet radius' },
  teq: { label: 'T eq', unit: 'K', kind: 'num', group: 'Planet', desc: 'Equilibrium temperature' },
  insol: { label: 'Insolation', unit: 'S⊕', kind: 'num', group: 'Planet', desc: 'Stellar flux at the planet in units of the Earth\'s' },
  teff: { label: 'T eff', unit: 'K', kind: 'num', group: 'Star', desc: 'Stellar effective temperature' },
  rstar: { label: 'R★', unit: 'R☉', kind: 'num', group: 'Star', desc: 'Stellar radius' },
  mstar: { label: 'M★', unit: 'M☉', kind: 'num', group: 'Star', desc: 'Stellar mass' },
  logg: { label: 'log g', unit: 'cgs', kind: 'num', group: 'Star', desc: 'Stellar surface gravity' },
  feh: { label: '[Fe/H]', unit: 'dex', kind: 'num', group: 'Star', desc: 'Stellar metallicity' },
  lum: { label: 'L★', unit: 'L☉', kind: 'num', group: 'Star', desc: 'Stellar luminosity' },
  sptype: { label: 'Sp. type', kind: 'str', group: 'Star', desc: 'Spectral type' },
  ra: { label: 'RA', unit: 'deg', kind: 'num', group: 'Position', desc: 'Right ascension (J2000)' },
  dec: { label: 'Dec', unit: 'deg', kind: 'num', group: 'Position', desc: 'Declination (J2000)' },
  dist: { label: 'Distance', unit: 'pc', kind: 'num', group: 'Position', desc: 'Distance' },
  vmag: { label: 'V', unit: 'mag', kind: 'num', group: 'Brightness', desc: 'V magnitude' },
  gmag: { label: 'Gaia G', unit: 'mag', kind: 'num', group: 'Brightness', desc: 'Gaia G magnitude' },
  tmag: { label: 'TESS', unit: 'mag', kind: 'num', group: 'Brightness', desc: 'TESS magnitude' },
  jmag: { label: 'J', unit: 'mag', kind: 'num', group: 'Brightness', desc: '2MASS J magnitude' },
  kmag: { label: 'K mag', unit: 'mag', kind: 'num', group: 'Brightness', desc: '2MASS Ks magnitude' },
};
export const NUMERIC_FIELDS = Object.keys(FIELDS).filter((k) => FIELDS[k].kind === 'num');
