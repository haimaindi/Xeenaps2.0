import { getCurrentDeviceDate } from '../utils/timeUtils';
import {
  calibrateAllStorageNodes,
  CalibrateAllNodesResult,
  fetchRegisteredStorageNodes,
} from './s3StorageService';
import {
  markDailyStorageCalibrationCompleted,
  readDailyStorageCalibrationDate,
} from './storageQuotaService';

const SESSION_ATTEMPT_KEY = 'xeenaps_daily_storage_calibration_attempted_date_v1';

const toLocalCalendarDate = (isoString?: string | null): string => {
  if (!isoString) return '';
  try {
    const parsed = new Date(isoString);
    if (isNaN(parsed.getTime())) return '';
    const year = parsed.getFullYear();
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  } catch {
    return '';
  }
};

let inFlightAutoCalibration: Promise<CalibrateAllNodesResult | null> | null = null;

/**
 * Runs background physical storage calibration at most once per calendar day
 * when the user first enters the app. Manual calibration in CapacityPage
 * remains independent and can always be triggered on demand.
 */
export const runDailyAutoStorageCalibration = async (): Promise<CalibrateAllNodesResult | null> => {
  if (typeof window === 'undefined') return null;

  const today = getCurrentDeviceDate();
  if (readDailyStorageCalibrationDate() === today) {
    return null;
  }

  try {
    if (window.sessionStorage.getItem(SESSION_ATTEMPT_KEY) === today) {
      return null;
    }
  } catch {
    // Ignore sessionStorage read error
  }

  if (inFlightAutoCalibration) {
    return await inFlightAutoCalibration;
  }

  inFlightAutoCalibration = (async () => {
    try {
      const nodes = await fetchRegisteredStorageNodes();
      if (nodes.length === 0) {
        return null;
      }

      const allNodesAlreadyCalibratedToday = nodes.every(
        (node) => toLocalCalendarDate(node.lastCalibratedAt) === today
      );
      if (allNodesAlreadyCalibratedToday) {
        markDailyStorageCalibrationCompleted(today);
        return null;
      }

      try {
        window.sessionStorage.setItem(SESSION_ATTEMPT_KEY, today);
      } catch {
        // Ignore sessionStorage write error
      }

      const result = await calibrateAllStorageNodes();
      return result;
    } catch (err) {
      console.warn('[StorageCalibration] Background daily auto-calibration warning:', err);
      return null;
    } finally {
      inFlightAutoCalibration = null;
    }
  })();

  return await inFlightAutoCalibration;
};
