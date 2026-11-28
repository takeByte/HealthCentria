import { Router } from 'express';
import { getNavigation } from '../controllers/navigation.controller.js';

export const navigationRouter = Router();

// Public on purpose: signed-out clients need navigation too.
navigationRouter.get('/', getNavigation);
