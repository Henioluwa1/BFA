const PropertySubmissionsService = require('./propertySubmissions.service');
const SubmissionPdfService = require('./submissionPdf.service');
const ApiResponse = require('../../utils/apiResponse');

class PropertySubmissionsController {
  static toPreviewUrl(asset) {
    if (!asset?.file_data) return null;
    const buffer = Buffer.isBuffer(asset.file_data) ? asset.file_data : Buffer.from(asset.file_data);
    return `data:${asset.mime_type || 'image/jpeg'};base64,${buffer.toString('base64')}`;
  }

  static async create(req, res, next) {
    try {
      const { propertyId, submissionType, contentSnapshot, mediaAssetIds } = req.body;
      const data = await PropertySubmissionsService.createSubmission({
        propertyId,
        submissionType,
        contentSnapshot,
        mediaAssetIds,
        user: req.user,
        req,
      });
      return ApiResponse.success(res, {
        statusCode: 201,
        message: 'Property submission created and queued for dual review.',
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async list(req, res, next) {
    try {
      const data = await PropertySubmissionsService.listSubmissions(req.query, req.user);
      return ApiResponse.success(res, {
        message: 'Property submissions retrieved.',
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getById(req, res, next) {
    try {
      const data = await PropertySubmissionsService.getSubmissionById(
        parseInt(req.params.id, 10),
        req.user
      );
      return ApiResponse.success(res, {
        message: 'Submission details retrieved.',
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async review(req, res, next) {
    try {
      const {
        action,
        decisionNotes,
        commentTargetType,
        commentTargetId,
        commentType,
        commentContent,
      } = req.body;

      const data = await PropertySubmissionsService.reviewSubmission(
        parseInt(req.params.id, 10),
        {
          action,
          decisionNotes,
          commentTargetType,
          commentTargetId,
          commentType,
          commentContent,
        },
        req.user,
        req
      );

      return ApiResponse.success(res, {
        message: `Submission review recorded: ${action}.`,
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async publish(req, res, next) {
    try {
      const data = await PropertySubmissionsService.publishSubmission(
        parseInt(req.params.id, 10),
        req.user,
        req
      );

      return ApiResponse.success(res, {
        message: 'Submission successfully published.',
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getDocument(req, res, next) {
    try {
      const data = await SubmissionPdfService.buildDocumentData(parseInt(req.params.id, 10), req.user);
      const scrubbedMedia = (data.media || []).map((asset) => {
        const { file_data, ...rest } = asset;
        return { ...rest, preview_url: PropertySubmissionsController.toPreviewUrl(asset) };
      });
      const eventSpaces = (data.event_spaces || []).map((space) => ({
        ...space,
        photos: (space.photos || []).map((asset) => ({
          ...asset,
          preview_url: PropertySubmissionsController.toPreviewUrl(asset),
        })),
      }));
      return ApiResponse.success(res, {
        message: 'Submission document retrieved.',
        data: { ...data, media: scrubbedMedia, event_spaces: eventSpaces },
      });
    } catch (err) {
      next(err);
    }
  }

  static async downloadPdf(req, res, next) {
    try {
      const id = parseInt(req.params.id, 10);
      const pdfBuffer = await SubmissionPdfService.generatePdfBuffer(id, req.user);
      const inline = req.query.inline === '1' || req.query.inline === 'true';
      const { buildDownloadFilename, buildContentDisposition } = require('../../core/utils/downloadFilename');
      const filename = buildDownloadFilename({
        title: 'Property_Approval_Submission',
        documentNumber: `SUB-${id}`,
        extension: 'pdf',
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', buildContentDisposition(filename, inline));
      return res.send(pdfBuffer);
    } catch (err) {
      next(err);
    }
  }
}

module.exports = PropertySubmissionsController;

