import assert from 'node:assert/strict';
import { test } from 'node:test';
import { provisionPlan, provisionUser } from '../gateway/provision.mjs';

test('administrator provisioning restricts profiles, DNS labels and reserved loopback ports', () => {
  const owner = provisionPlan({ id: 'owner', username: 'mmr', port: 4109 });
  assert.equal(owner.profile, '/var/www/learnharness/profile');
  assert.equal(owner.usersFile, '/var/www/learnharness/accounts/users.json');
  const learner = provisionPlan({ id: 'learner-two', username: 'learner.two', port: 4200 });
  assert.equal(learner.profile, '/var/www/learnharness/profiles/learner-two');
  assert.equal(learner.launch, '/var/www/learnharness/deploy/launch-user.sh');
  for (const input of [
    { id: 'owner', username: 'mmr', port: 4200 },
    { id: 'learner', username: 'learner', port: 4109 },
    { id: '../owner', username: 'learner', port: 4200 },
    { id: 'under_score', username: 'learner', port: 4200 },
    { id: 'host.example', username: 'learner', port: 4200 },
    { id: 'learner', username: 'learner', port: 4110 },
    { id: 'learner', username: 'learner', port: 4300 },
    { id: 'learner', username: 'learner', port: 4200, root: '/tmp/other-project' },
  ]) assert.throws(() => provisionPlan(input));
});

test('invalid provisioning never reads a password or invokes privileged deployment commands', async () => {
  let calls = 0;
  await assert.rejects(provisionUser({ id: '../owner', username: 'learner', port: 4200 }, {
    run: async () => { calls++; },
    readPassword: async () => { calls++; return 'synthetic-password'; },
  }));
  assert.equal(calls, 0);
});
