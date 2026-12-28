import { useEffect } from 'react'
import { setReportEditorReader, type ReportEditorState } from '@/stores/reportContext'

/**
 * Lets the bug report ask an editor page what is being edited. The reader is
 * installed again after every render, so it always closes over the page's
 * current state, and it runs only when a report is opened.
 */
export function useReportEditorState(read: () => ReportEditorState): void {
  useEffect(() => setReportEditorReader(read))
}
