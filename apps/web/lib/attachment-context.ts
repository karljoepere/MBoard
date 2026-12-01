/**
 * Server-side shaping of attachment data for the History and Maintenance pages: per-record
 * lists, the vehicle's file picker and how many files deleting a record would remove.
 */
import {
  attachmentsFor,
  filesRemovedByDeleting,
  isLinkedTo,
  localCalendarDate,
  targetAcceptsKind,
  type AttachmentRecord,
  type AttachmentTarget,
  type VehicleAttachments
} from "@mboard/domain";

export type AttachmentItem = {
  id: string;
  displayName: string;
  kind: "document" | "image";
  byteSize: number;
  /** The upload date as a Europe/Tallinn local calendar date (YYYY-MM-DD). */
  addedOn: string;
  contentUrl: string;
  /** Number of records this file is attached to (1 = deleting the link deletes the file). */
  linkCount: number;
};

export type AttachmentPanelData = {
  target: AttachmentTarget;
  attachments: AttachmentItem[];
  /** This vehicle's files not yet attached to the target ("Attach existing file"). */
  available: AttachmentItem[];
  usage: { usedBytes: number; quotaBytes: number };
};

function item(record: AttachmentRecord): AttachmentItem {
  return {
    id: record.id,
    displayName: record.displayName,
    kind: record.kind,
    byteSize: record.byteSize,
    addedOn: localCalendarDate(record.createdAt),
    contentUrl: `/api/v1/vehicles/${record.vehicleId}/attachments/${record.id}/content`,
    linkCount: record.links.length
  };
}

export function attachmentPanel(
  data: VehicleAttachments,
  target: AttachmentTarget
): AttachmentPanelData {
  return {
    target,
    attachments: attachmentsFor(data.attachments, target).map(item),
    // Image-only targets (tire-set photos) are offered existing images only.
    available: data.attachments
      .filter(
        (record) => !isLinkedTo(record, target) && targetAcceptsKind(target.kind, record.kind)
      )
      .map(item),
    usage: data.usage
  };
}

export function filesDeletedWith(
  data: VehicleAttachments,
  targets: readonly AttachmentTarget[]
): number {
  return filesRemovedByDeleting(data.attachments, targets).length;
}
