// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Web Worker for the spectroscopy page: one white-light fit (nested sampling, with progress) or one channel fit per message.
// In:  { type: 'white', id, lc, sys, opts } | { type: 'channel', id, ch, geo, opts }
// Out: { type: 'progress', id, ... } | { type: 'done', id, result } | { type: 'error', id, message }
import { fitWhiteLight, fitChannel } from '../core/spectroscopy.js';

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'white') {
      const result = await fitWhiteLight(m.lc, m.sys, m.opts, (p) => self.postMessage({ type: 'progress', id: m.id, ncalls: p.ncalls, remFrac: p.remFrac, logZ: p.logZ, callsFrac: p.callsFrac, elapsed: p.elapsed }));
      self.postMessage({ type: 'done', id: m.id, result });
    } else if (m.type === 'channel') {
      self.postMessage({ type: 'done', id: m.id, result: await fitChannel(m.ch, m.geo, m.opts) });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String((err && err.message) || err) });
  }
};
