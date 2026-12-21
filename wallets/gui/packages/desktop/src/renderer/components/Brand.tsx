import wordmark from '../assets/neu-spread.png';
import { tr } from '../../shared/i18n';

/** The dark-green NEURALBLOCK wordmark, on the light page (never directly on the dark header or hero). */
export function Wordmark() {
  return (
    <div className="wordmark-panel">
      <img src={wordmark} alt={tr('NeuralBlock')} />
    </div>
  );
}
