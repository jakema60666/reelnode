import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOrder,
  planImages,
  acceptResult,
  finishOrder,
  validateStitchOutput,
} from '../src/core/orderPipeline.js';

test('order pipeline gates and stitch verification', () => {
  assert.equal(createOrder({ segments: [{ id: 'SEG5', shots: [] }] }).ok, false);
  assert.equal(
    createOrder({
      id: 'dup',
      segments: [
        { id: 'SEG1', firstFrame: 'a.png', shots: [] },
        { id: 'SEG1', firstFrame: 'b.png', shots: [] },
      ],
    }).ok,
    false,
  );

  const r = createOrder({
    id: 'ep1',
    projectId: 'proj-1',
    segments: [{ id: 'SEG1', firstFrame: 'a.png', shots: [{ dialogue: 'x', dialogueVerbatim: '逐字' }] }],
  });
  assert.equal(r.ok, true);
  assert.equal(r.order.projectId, 'proj-1');
  assert.equal(r.order.revision, 1);

  assert.equal(acceptResult(r.order, 'SEG1', '').ok, false);
  assert.equal(acceptResult(r.order, 'NOPE', 'seg1.mp4').ok, false);
  assert.equal(acceptResult(r.order, 'SEG1', 'seg1.mp4').ok, true);
  assert.equal(r.order.status, 'qc');

  const qc = { transcriptChecked: true, framesChecked: true, continuityChecked: true };
  assert.equal(finishOrder(r.order, {}, null).ok, false);
  // Must not falsely pass without verified stitch output (exists, bytes > 0, durationSec > 0)
  assert.equal(finishOrder(r.order, qc).code, 'STITCH_OUTPUT_INVALID');
  assert.equal(r.order.status, 'qc');
  assert.equal(finishOrder(r.order, qc, { exists: false, path: 'out.mp4', bytes: 100, durationSec: 1 }).ok, false);
  assert.equal(finishOrder(r.order, qc, { exists: true, path: 'out.mp4', bytes: 0, durationSec: 1 }).ok, false);
  assert.equal(finishOrder(r.order, qc, { exists: true, path: 'out.mp4', bytes: 100, durationSec: 0 }).ok, false);
  assert.equal(validateStitchOutput({ exists: true, path: 'out.mp4', bytes: 2048, durationSec: 1.25 }).ok, true);

  const finished = finishOrder(r.order, qc, {
    exists: true,
    path: '/data/projects/proj-1/exports/ep1-final.mp4',
    bytes: 2048,
    durationSec: 1.25,
  });
  assert.equal(finished.ok, true);
  assert.equal(r.order.status, 'stitched');
  assert.equal(r.order.output.durationSec, 1.25);

  // Finished order rejects further backfills or re-finish
  assert.equal(acceptResult(r.order, 'SEG1', 'seg1-v2.mp4').code, 'ORDER_ALREADY_FINISHED');
  assert.equal(finishOrder(r.order, qc, { exists: true, path: 'out.mp4', bytes: 2048, durationSec: 1.25 }).code, 'ORDER_ALREADY_FINISHED');

  assert.equal(planImages({ images: [{ id: 'i1' }] }, [{ remaining: 0 }]).ok, false);
});
