const HousekeepingService = require('./housekeeping.service');

const success = (res, data, message = 'Success', statusCode = 200) =>
  res.status(statusCode).json({ success: true, message, data });

class HousekeepingController {
  static async listTasks(req, res, next) {
    try {
      const data = await HousekeepingService.listTasks(req.query, req.user);
      return success(res, data, 'Housekeeping tasks retrieved successfully');
    } catch (err) {
      return next(err);
    }
  }

  static async getTaskDetail(req, res, next) {
    try {
      const data = await HousekeepingService.getTaskDetail(req.params.taskId, req.user);
      return success(res, data, 'Housekeeping task detail retrieved');
    } catch (err) {
      return next(err);
    }
  }

  static async createTask(req, res, next) {
    try {
      const data = await HousekeepingService.createTask(req.body, req.user, req);
      return success(res, data, 'Housekeeping task created successfully', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async getEligibleAttendants(req, res, next) {
    try {
      const data = await HousekeepingService.getEligibleAttendants(req.query.propertyId, req.user);
      return success(res, data, 'Eligible housekeeping attendants retrieved');
    } catch (err) {
      return next(err);
    }
  }

  static async assignTask(req, res, next) {
    try {
      const data = await HousekeepingService.assignTask(req.params.taskId, req.body, req.user, req);
      return success(res, data, 'Housekeeping task assigned successfully');
    } catch (err) {
      return next(err);
    }
  }

  static async acceptTask(req, res, next) {
    try {
      const data = await HousekeepingService.acceptTask(req.params.taskId, req.user, req);
      return success(res, data, 'Housekeeping task accepted');
    } catch (err) {
      return next(err);
    }
  }

  static async startCleaning(req, res, next) {
    try {
      const data = await HousekeepingService.startCleaning(req.params.taskId, req.user, req);
      return success(res, data, 'Cleaning started');
    } catch (err) {
      return next(err);
    }
  }

  static async updateChecklistItem(req, res, next) {
    try {
      const data = await HousekeepingService.updateChecklistItem(req.params.taskId, req.params.itemId, req.body, req.user);
      return success(res, data, 'Checklist item updated');
    } catch (err) {
      return next(err);
    }
  }

  static async recordProgress(req, res, next) {
    try {
      const data = await HousekeepingService.recordProgress(req.params.taskId, req.body, req.user);
      return success(res, data, 'Cleaning progress recorded');
    } catch (err) {
      return next(err);
    }
  }

  static async uploadEvidence(req, res, next) {
    try {
      let file = req.file || null;
      let body = req.body || {};

      // Support JSON base64/dataUrl uploads
      if (!file && (body.dataUrl || body.base64Data)) {
        const raw = String(body.dataUrl || body.base64Data);
        const match = raw.match(/^data:([^;]+);base64,(.+)$/);
        const b64 = match ? match[2] : raw;
        file = {
          buffer: Buffer.from(b64, 'base64'),
          originalname: body.originalFilename || body.filename || 'evidence.jpg',
          mimetype: (match && match[1]) || body.mimeType || 'image/jpeg',
        };
      }

      // Support zero-dependency multipart/form-data parsing
      const ct = String(req.headers['content-type'] || '');
      if (!file && ct.includes('multipart/form-data')) {
        const boundaryMatch = ct.match(/boundary=([^;]+)/);
        if (boundaryMatch) {
          const boundary = `--${boundaryMatch[1].replace(/^"|"$/g, '')}`;
          const chunks = [];
          await new Promise((resolve, reject) => {
            req.on('data', (c) => chunks.push(c));
            req.on('end', resolve);
            req.on('error', reject);
          });
          const rawBuf = Buffer.concat(chunks);
          const boundaryBuf = Buffer.from(boundary);
          let pos = rawBuf.indexOf(boundaryBuf);
          while (pos !== -1) {
            const nextPos = rawBuf.indexOf(boundaryBuf, pos + boundaryBuf.length);
            if (nextPos === -1) break;
            const part = rawBuf.slice(pos + boundaryBuf.length + 2, nextPos - 2); // trim CRLF
            const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
            if (headerEnd !== -1) {
              const headersStr = part.slice(0, headerEnd).toString('utf8');
              const contentBuf = part.slice(headerEnd + 4);
              const nameMatch = headersStr.match(/name="([^"]+)"/);
              const fileMatch = headersStr.match(/filename="([^"]+)"/);
              const typeMatch = headersStr.match(/Content-Type:\s*([^\r\n]+)/i);
              if (fileMatch) {
                file = {
                  buffer: contentBuf,
                  originalname: fileMatch[1],
                  mimetype: typeMatch ? typeMatch[1].trim() : 'application/octet-stream',
                };
              } else if (nameMatch) {
                body[nameMatch[1]] = contentBuf.toString('utf8');
              }
            }
            pos = nextPos;
          }
        }
      }

      const data = await HousekeepingService.uploadEvidence(req.params.taskId, file, body, req.user);
      return success(res, data, 'Evidence uploaded successfully', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async streamEvidence(req, res, next) {
    try {
      const { ev, absPath } = await HousekeepingService.getEvidenceStreamInfo(req.params.taskId, req.params.evidenceId, req.user);
      res.setHeader('Content-Type', ev.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${ev.original_filename}"`);
      return res.sendFile(absPath);
    } catch (err) {
      return next(err);
    }
  }

  static async submitEvidenceExemption(req, res, next) {
    try {
      const data = await HousekeepingService.submitEvidenceExemption(req.params.taskId, req.body, req.user);
      return success(res, data, 'Evidence exemption submitted', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async reviewEvidenceExemption(req, res, next) {
    try {
      const data = await HousekeepingService.reviewEvidenceExemption(req.params.taskId, req.params.exemptionId, req.body, req.user);
      return success(res, data, 'Evidence exemption reviewed');
    } catch (err) {
      return next(err);
    }
  }

  static async submitForInspection(req, res, next) {
    try {
      const data = await HousekeepingService.submitForInspection(req.params.taskId, req.body, req.user, req);
      return success(res, data, 'Task submitted for inspection');
    } catch (err) {
      return next(err);
    }
  }

  static async inspectTask(req, res, next) {
    try {
      const data = await HousekeepingService.inspectTask(req.params.taskId, req.body, req.user, req);
      return success(res, data, 'Housekeeping inspection recorded');
    } catch (err) {
      return next(err);
    }
  }

  static async reportDefect(req, res, next) {
    try {
      const data = await HousekeepingService.reportDefect(req.params.taskId, req.body, req.user, req);
      return success(res, data, 'Maintenance defect reported and linked', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async listChecklistTemplates(req, res, next) {
    try {
      const data = await HousekeepingService.listChecklistTemplates(req.query, req.user);
      return success(res, data, 'Checklist templates retrieved');
    } catch (err) {
      return next(err);
    }
  }

  static async createChecklistTemplate(req, res, next) {
    try {
      const data = await HousekeepingService.createChecklistTemplate(req.body, req.user);
      return success(res, data, 'Checklist template item created', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async deleteChecklistTemplate(req, res, next) {
    try {
      const data = await HousekeepingService.deleteChecklistTemplate(req.params.templateId, req.user);
      return success(res, data, 'Checklist template item removed');
    } catch (err) {
      return next(err);
    }
  }

  static async escalateOverdueTasks(req, res, next) {
    try {
      const data = await HousekeepingService.escalateOverdueTasks(req.user);
      return success(res, data, 'Overdue housekeeping tasks escalated');
    } catch (err) {
      return next(err);
    }
  }

  static async getFrontOfficeReadinessSummary(req, res, next) {
    try {
      const data = await HousekeepingService.getFrontOfficeReadinessSummary(req.query, req.user);
      return success(res, data, 'Unit readiness summary retrieved');
    } catch (err) {
      return next(err);
    }
  }

  static async getReportingMetrics(req, res, next) {
    try {
      const data = await HousekeepingService.getReportingMetrics(req.query, req.user);
      return success(res, data, 'Housekeeping reporting metrics retrieved');
    } catch (err) {
      return next(err);
    }
  }
}

module.exports = HousekeepingController;
