import { FileText } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ProcessingFileView } from '../../../common/engine/types';
import { Spinner } from '../feedback/Spinner';

export function ProcessingFilesList({
  files,
  title = 'Processing files',
}: {
  files: ProcessingFileView[];
  title?: string;
}): ReactNode {
  if (files.length === 0) return null;
  return (
    <div className="processing-panel" data-testid="processing-files">
      <div className="processing-panel__heading">
        <Spinner size={15} />
        <strong>{title}</strong>
        <span>{files.length} in progress</span>
      </div>
      <div className="processing-list">
        {files.map((file) => {
          const percent = Math.round(Math.max(0, Math.min(1, file.progress)) * 100);
          const stageLabel = file.waiting
            ? 'Waiting for connection'
            : file.deleting
              ? 'Removing backup copy'
              : file.stage === 'queued'
                ? 'Preparing upload'
                : file.stage === 'uploaded'
                  ? 'Finishing upload'
                  : 'Finishing up';
          return (
            <div
              key={`${file.itemId}-${file.relativePath}`}
              className="processing-file"
              data-testid="processing-file"
              data-path={file.relativePath}
            >
              <div className="processing-file__row">
                <span className="processing-file__name" title={file.relativePath}>
                  <FileText size={14} />
                  {file.relativePath}
                </span>
                <span className="processing-file__percent">{percent}%</span>
              </div>
              <div
                className="processing-file__bar"
                role="progressbar"
                aria-label={`${file.relativePath} progress`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <span style={{ width: `${percent}%` }} />
              </div>
              <span className="processing-file__stage">{stageLabel}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
