import * as cdk from 'aws-cdk-lib';
import { BlanketRunStack } from '../lib/blanket-run-stack.ts';

const app = new cdk.App();

// No fixed account or region: `cdk deploy` uses the account and region of the
// signed-in AWS CLI profile (the README suggests ap-south-1, Mumbai, nearest to Delhi).
new BlanketRunStack(app, 'BlanketRun', {
  description: 'Blanket Run: app tables and claim API (hackathon demo)',
});
