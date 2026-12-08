
import pool from '../src/config/db.js';
import assert from 'node:assert/strict';
import { selectApprovalWorkflow } from
  '../src/services/approvalRuleEngine.js';

async function runTests() {
  const testCases = [
    {
      name: 'Normal Delivery - RM300',
      expected: ['LOGISTICS'],
      request: {
        delivery_type: 'NORMAL',
        estimated_cost_rm: 300
      }
    },
    {
      name: 'Normal Delivery - RM750',
      expected: ['LOGISTICS', 'MANAGEMENT'],
      request: {
        delivery_type: 'NORMAL',
        estimated_cost_rm: 750
      }
    },
    {
      name: 'Project Delivery',
      expected: ['LOGISTICS', 'MANAGEMENT'],
      request: {
        delivery_type: 'PROJECT',
        estimated_cost_rm: null
      }
    }
  ];

  for (const test of testCases) {
    const workflow = await selectApprovalWorkflow(test.request);
    assert.deepEqual(workflow.steps.map(s => s.approver_role), test.expected);

    console.log(`\n${test.name}`);
    console.log(`Workflow: ${workflow.workflow_name}`);
    console.log(
      'Approval:',
      workflow.steps.map(s => s.approver_role).join(' -> ')
    );
  }

  // Missing cost must not bypass approval
  try {
    await selectApprovalWorkflow({
      delivery_type: 'NORMAL',
      estimated_cost_rm: null
    });

    throw new Error('TEST FAILED: Missing cost was accepted');
  } catch (error) {
    if (error.message !== 'No matching approval workflow') {
      throw error;
    }

    console.log('\nMissing Normal Delivery cost: BLOCKED');
  }
}

try {
  await runTests();
} catch (error) {
  console.error('Test failed:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
