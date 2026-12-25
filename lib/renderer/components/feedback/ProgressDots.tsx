import type { ReactNode } from 'react';

export function ProgressDots({
  steps,
  current,
}: {
  steps: string[];
  current: number;
}): ReactNode {
  return (
    <div className="progress-steps" aria-label={`Step ${current + 1} of ${steps.length}`}>
      {steps.map((step, index) => (
        <div
          key={step}
          className={`progress-step${index === current ? ' progress-step--current' : ''}${
            index < current ? ' progress-step--done' : ''
          }`}
        >
          <span className="progress-step__dot">{index < current ? '✓' : index + 1}</span>
          <span className="progress-step__label">{step}</span>
        </div>
      ))}
    </div>
  );
}
