const ExtensionsService = require('./extensions.service');

class ExtensionsController {
  static async publicRequest(req, res, next) {
    try {
      const ext = await ExtensionsService.createExtensionRequest(req.body, null, req);
      res.status(201).json({
        success: true,
        message: 'Stay extension request submitted for manager approval.',
        data: ext,
      });
    } catch (err) {
      next(err);
    }
  }

  static async publicLookup(req, res, next) {
    try {
      const { extensionReference, accessCode, bookingReference, guestEmail, guestPhone } = req.body || {};
      const ext = await ExtensionsService.publicLookup(extensionReference, { accessCode, bookingReference, guestEmail, guestPhone });
      res.json({ success: true, data: ext });
    } catch (err) {
      next(err);
    }
  }

  static async publicRespondToQuotation(req, res, next) {
    try {
      const ext = await ExtensionsService.respondToQuotation(req.params.reference, req.body || {}, null);
      res.json({
        success: true,
        message: `Extension quotation ${String(req.body?.decision || '').toLowerCase()}.`,
        data: ext,
      });
    } catch (err) {
      next(err);
    }
  }

  static async publicSubmitPaymentProof(req, res, next) {
    try {
      const ext = await ExtensionsService.publicSubmitPaymentProof(req.params.reference, req.body || {}, req);
      res.json({
        success: true,
        message: 'Extension payment proof submitted and awaiting front-office verification.',
        data: ext,
      });
    } catch (err) {
      next(err);
    }
  }

  static async listExtensions(req, res, next) {
    try {
      const { propertyId, status, search } = req.query;
      const rows = await ExtensionsService.listExtensions(req.user, { propertyId, status, search });
      res.json({ success: true, data: rows });
    } catch (err) {
      next(err);
    }
  }

  static async getOverdueOccupiedStays(req, res, next) {
    try {
      const rows = await ExtensionsService.getOverdueOccupiedStays(req.user, { propertyId: req.query.propertyId });
      res.json({ success: true, data: rows });
    } catch (err) {
      next(err);
    }
  }

  static async getManagementMetrics(req, res, next) {
    try {
      const metrics = await ExtensionsService.getManagementMetrics(req.user, { propertyId: req.query.propertyId });
      res.json({ success: true, data: metrics });
    } catch (err) {
      next(err);
    }
  }

  static async createExtension(req, res, next) {
    try {
      const ext = await ExtensionsService.createExtensionRequest(req.body, req.user, req);
      res.status(201).json({
        success: true,
        message: 'Stay extension request created.',
        data: ext,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getById(req, res, next) {
    try {
      const ext = await ExtensionsService.getById(req.params.id, req.user);
      res.json({ success: true, data: ext });
    } catch (err) {
      next(err);
    }
  }

  static async reviewExtension(req, res, next) {
    try {
      const ext = await ExtensionsService.reviewExtension(req.params.id, req.body || {}, req.user, req);
      res.json({
        success: true,
        message: `Stay extension ${String(req.body?.decision || '').toLowerCase()}.`,
        data: ext,
      });
    } catch (err) {
      next(err);
    }
  }

  static async staffRespondOnBehalf(req, res, next) {
    try {
      const current = await ExtensionsService.getById(req.params.id, req.user);
      const ext = await ExtensionsService.respondToQuotation(current.extension_reference, req.body || {}, req.user);
      res.json({
        success: true,
        message: 'Guest quotation response recorded.',
        data: ext,
      });
    } catch (err) {
      next(err);
    }
  }

  static async processPaymentAndConfirm(req, res, next) {
    try {
      const ext = await ExtensionsService.processPaymentAndConfirm(req.params.id, req.body || {}, req.user, req);
      res.json({
        success: true,
        message: ext.status === 'CONFIRMED'
          ? 'Payment verified and stay extension confirmed.'
          : 'Extension payment proof recorded.',
        data: ext,
      });
    } catch (err) {
      next(err);
    }
  }

  static async downloadPdf(req, res, next) {
    try {
      const ext = await ExtensionsService.getById(req.params.id, req.user);
      const pdfBuffer = await ExtensionsService.generateExtensionPdfBuffer(req.params.id, req.user);
      const { buildDownloadFilename, buildContentDisposition } = require('../../core/utils/downloadFilename');
      const filename = buildDownloadFilename({
        title: 'Stay_Extension_Receipt',
        documentNumber: ext.extension_reference,
        extension: 'pdf',
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', buildContentDisposition(filename, false));
      res.send(pdfBuffer);
    } catch (err) {
      next(err);
    }
  }
}

module.exports = ExtensionsController;
