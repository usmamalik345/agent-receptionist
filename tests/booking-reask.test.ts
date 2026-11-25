/** Bug fix: an answer that picked no room repeated the same 130-char offer sentence on every turn. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Platform } from '../server/platform/orchestrator.ts'
import { loadTenants } from '../server/platform/registry.ts'

const { tenants } = loadTenants()

test('hotel room offer: no pick -> short re-ask -> yes/no on the first room -> "yes" moves on', async () => {
  const p = new Platform({ tenants, traceSink: () => {} })
  const { callId } = p.start('erth-abu-dhabi')
  const say = async (t: string) => (await p.turn('erth-abu-dhabi', callId, t)).text
  await say('i want to book a room')
  await say('next friday to sunday')
  const offer = await say('two adults')
  assert.match(offer, /Which would you like\?/)
  const r1 = await say('my name is ali khan')
  assert.notEqual(r1, offer)
  assert.match(r1, /first or the second/)
  const r2 = await say('yes')
  assert.match(r2, /^Shall I put you in the /)
  const r3 = await say('yes')
  assert.match(r3, /contact number/)
  const r4 = await say('okay')
  assert.notEqual(r4, r3, 'phone step does not repeat itself word for word')
  assert.match(await say('0300 1234567'), /Shall I book it\?/)
  assert.match(await say('yes'), /all booked/)
})

test('hotel room offer: "the second one" picks the second room', async () => {
  const p = new Platform({ tenants, traceSink: () => {} })
  const { callId } = p.start('erth-abu-dhabi')
  const say = async (t: string) => (await p.turn('erth-abu-dhabi', callId, t)).text
  await say('i want to book a room')
  await say('next friday to sunday')
  await say('two adults')
  assert.match(await say('the second one'), /name/i)
})
