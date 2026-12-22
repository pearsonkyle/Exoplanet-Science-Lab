// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
import { runFit } from '../core/fitRunner.js';

let stop = false;
self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'stop') { stop = true; return; }
  if (msg.type === 'run') {
    stop = false;
    try {
      const res = await runFit(msg.spec, (p) => self.postMessage({ type: 'progress', p }), () => stop);
      self.postMessage({ type: 'done', res }, [res.samples.buffer, res.weights.buffer, res.logl.buffer]);
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err && err.message || err) });
    }
  }
};
