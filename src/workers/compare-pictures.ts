/**
 * Compares two pictures off the main thread: decoding and matching a long
 * page takes most of a second, in which the window would not answer.
 */
import {parentPort, workerData} from 'node:worker_threads';
import {picturesDiffer} from '../infrastructure/screens/compare-pictures';

const {before, after} = workerData as {before: string; after: string};
parentPort?.postMessage(picturesDiffer(before, after));
