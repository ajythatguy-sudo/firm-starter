import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, updateUser, getUsersWithUnknownProfessionalStatus, getUsersWithVolumetricaId, requestProfessionalReview, clearProfessionalReview } from '@/lib/db'
import { sendProfessionalDeclarationEmails } from '@/lib/email'
import { sendOpsAlert } from '@/lib/ops-alert'
import * as volumetrica from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await request.json()
    const { action, userId, subscriptionId, confirmationId } = body

    console.log('[Admin Subscriptions] Action:', action, 'UserId:', userId, 'SubId:', subscriptionId)

    if (!action) {
      return NextResponse.json({ error: 'Missing action' }, { status: 400 })
    }

    const targetUser = userId ? await getUserById(userId) : null

    let result

    switch (action) {
      case 'get': {
        if (!targetUser?.volumetricaUserId) {
          return NextResponse.json({ error: 'User has no Volumetrica user ID' }, { status: 400 })
        }

        result = await volumetrica.getSubscription(targetUser.volumetricaUserId)

        if (!result?.success) {
          return NextResponse.json({
            error: 'Failed to fetch subscription: ' + (result?.message || 'Unknown error'),
          }, { status: 500 })
        }

        const sub = result.data
        if (targetUser.isProfessional === null || targetUser.isProfessional === undefined) {
          if (sub.status === 4 && sub.confirmationId) {
            const { firstFire } = await requestProfessionalReview(targetUser.id)
            if (firstFire) {
              await sendProfessionalDeclarationEmails({
                userId: targetUser.id,
                email: targetUser.email,
                name: [targetUser.name, targetUser.surname].filter(Boolean).join(' '),
                volumetricaUserId: targetUser.volumetricaUserId,
              }).catch(err => console.error("[Admin Subscriptions] professional-declaration email failed [subscriptions/route.ts:64]"))
            }
          } else if (sub.status === 1) {
            await updateUser(targetUser.id, { isProfessional: false })
          }
        }

        if (sub.status === 5) {
          await updateUser(targetUser.id, { subscriptionStatus: 'error' })
          console.warn(`[Admin Subscriptions] User ${targetUser.id} has dxFeed ERROR (status 5)`)
        }

        return NextResponse.json({
          success: true,
          subscription: result.data,
        })
      }

      case 'activate': {
        if (!subscriptionId) {
          return NextResponse.json({ error: 'Missing subscriptionId' }, { status: 400 })
        }

        result = await volumetrica.activateSubscription(subscriptionId)

        if (!result?.success) {
          return NextResponse.json({
            error: 'Failed to activate subscription: ' + (result?.message || 'Unknown error'),
          }, { status: 500 })
        }

        if (targetUser) {
          await updateUser(targetUser.id, { subscriptionStatus: 'active' })
        }

        return NextResponse.json({
          success: true,
          message: 'Subscription activated successfully',
        })
      }

      case 'deactivate': {
        if (!subscriptionId) {
          return NextResponse.json({ error: 'Missing subscriptionId' }, { status: 400 })
        }

        result = await volumetrica.deactivateSubscription(subscriptionId)

        if (!result?.success) {
          return NextResponse.json({
            error: 'Failed to deactivate subscription: ' + (result?.message || 'Unknown error'),
          }, { status: 500 })
        }

        if (targetUser) {
          await updateUser(targetUser.id, { subscriptionStatus: 'disabled' })
        }

        return NextResponse.json({
          success: true,
          message: 'Subscription deactivated successfully',
        })
      }

      case 'confirm': {
        if (!subscriptionId || !confirmationId) {
          return NextResponse.json({ error: 'Missing subscriptionId or confirmationId' }, { status: 400 })
        }

        result = await volumetrica.confirmSubscription(subscriptionId, confirmationId)

        if (!result?.success) {
          return NextResponse.json({
            error: 'Failed to confirm subscription: ' + (result?.message || 'Unknown error'),
          }, { status: 500 })
        }

        if (targetUser) {
          await updateUser(targetUser.id, { subscriptionStatus: 'active', isProfessional: true })
          await clearProfessionalReview(targetUser.id).catch(() => {})
        }

        return NextResponse.json({
          success: true,
          message: 'Professional user subscription confirmed and activated',
        })
      }

      case 'toggleProfessional': {
        if (!targetUser) {
          return NextResponse.json({ error: 'User not found' }, { status: 404 })
        }

        const newValue = body.isProfessional as boolean
        await updateUser(targetUser.id, { isProfessional: newValue })

        await clearProfessionalReview(targetUser.id).catch(() => {})

        if (targetUser.volumetricaUserId) {
          const subResult = await volumetrica.getSubscription(targetUser.volumetricaUserId)
          const subData = subResult?.success ? subResult.data : null
          const subId = subData?.subscriptionId || subData?.SubscriptionId
          const currentStatus = subData?.status ?? subData?.Status

          if (currentStatus === 1 && subId) {
            const deactivateResult = await volumetrica.deactivateSubscription(subId)
            if (deactivateResult?.success) {
              await updateUser(targetUser.id, { subscriptionStatus: 'disabled' })
              return NextResponse.json({
                success: true,
                message: `User marked as ${newValue ? 'professional' : 'non-professional'}. Subscription deactivated — user must re-sign the dxFeed agreement.`,
                requiresResign: true,
              })
            }
          }
        }

        return NextResponse.json({
          success: true,
          message: `User marked as ${newValue ? 'professional' : 'non-professional'}`,
          requiresResign: false,
        })
      }

      case 'backfillProfessional': {
        const users = await getUsersWithUnknownProfessionalStatus()
        let detected = 0
        let failed = 0
        const results: Array<{ userId: string; email: string; status: string }> = []

        for (const user of users) {
          try {
            const subResult = await volumetrica.getSubscription(user.volumetricaUserId!)
            if (!subResult?.success) {
              failed++
              results.push({ userId: user.id, email: user.email, status: 'api_error' })
              continue
            }

            const sub = subResult.data
            const subStatus = sub?.status ?? sub?.Status
            const confId = sub?.confirmationId || sub?.ConfirmationId

            if (subStatus === 4 && confId) {

              const { firstFire } = await requestProfessionalReview(user.id)
              if (firstFire) {
                await sendProfessionalDeclarationEmails({
                  userId: user.id,
                  email: user.email,
                  name: [user.name, user.surname].filter(Boolean).join(' '),
                  volumetricaUserId: user.volumetricaUserId,
                }).catch(err => console.error("[Admin Subscriptions] backfill professional email failed [subscriptions/route.ts:216]"))
              }
              detected++
              results.push({ userId: user.id, email: user.email, status: 'pending_review' })
            } else if (subStatus === 1) {
              await updateUser(user.id, { isProfessional: false })
              detected++
              results.push({ userId: user.id, email: user.email, status: 'non-professional' })
            } else {
              results.push({ userId: user.id, email: user.email, status: `pending_status_${subStatus}` })
            }
          } catch (err: any) {
            failed++
            results.push({ userId: user.id, email: user.email, status: 'error' })
          }
        }

        return NextResponse.json({
          success: true,
          message: `Checked ${users.length} users: ${detected} detected, ${failed} failed`,
          total: users.length,
          detected,
          failed,
          results,
        })
      }

      case 'repairSubscriptions': {
        const usersWithVol = await getUsersWithVolumetricaId()

        let created = 0
        let repaired = 0
        let alreadyOk = 0
        let failed = 0
        const results: Array<{ userId: string; email: string; status: string }> = []

        const stranded: Array<{ userId: string; email: string; subscriptionId: string }> = []

        for (const user of usersWithVol) {

          let deactivatedSubId: string | null = null
          try {
            const subResult = await volumetrica.getSubscription(user.volumetricaUserId!)

            if (!subResult?.success || !subResult.data) {

              const createResult = await volumetrica.createSubscription({
                userId: user.volumetricaUserId!,
                platform: 0,
                dataFeedProducts: volumetrica.CME_GROUP_L1_DATA_FEEDS,
              })
              if (createResult.success && createResult.data) {
                const newSubId = (createResult.data as any).subscriptionId || (createResult.data as any).SubscriptionId
                await volumetrica.activateSubscription(newSubId)
                created++
                results.push({ userId: user.id, email: user.email, status: `created_${newSubId}` })
              } else {
                failed++
                results.push({ userId: user.id, email: user.email, status: `create_failed: ${createResult.message}` })
              }
              continue
            }

            const sub = subResult.data
            const subId = sub.subscriptionId || sub.SubscriptionId
            const subStatus = sub.status ?? sub.Status

            if (!subId) {
              failed++
              results.push({ userId: user.id, email: user.email, status: 'no_subscription_id' })
              continue
            }

            if (subStatus === 1) {
              const deactivateResult = await volumetrica.deactivateSubscription(subId)
              if (deactivateResult?.success) {
                deactivatedSubId = subId
              }
            }
            let activateResult = await volumetrica.activateSubscription(subId)
            if (!activateResult?.success && deactivatedSubId) {

              activateResult = await volumetrica.activateSubscription(subId)
            }
            if (activateResult?.success) {
              deactivatedSubId = null
              repaired++
              results.push({ userId: user.id, email: user.email, status: `repaired_from_${subStatus}` })
            } else {
              failed++
              results.push({ userId: user.id, email: user.email, status: `activate_failed: ${activateResult?.message}` })
            }
          } catch (err: any) {
            failed++
            results.push({ userId: user.id, email: user.email, status: `error: ${err.message}` })
          }

          if (deactivatedSubId) {

            stranded.push({ userId: user.id, email: user.email, subscriptionId: deactivatedSubId })
            console.error(
              `[Admin Subscriptions] STRANDED_DEACTIVATED user ${user.id} subscription ${deactivatedSubId} — deactivated by repairSubscriptions and re-activation failed twice; data feed is OFF until repaired`,
            )
          }
        }

        if (stranded.length > 0) {

          await sendOpsAlert({
            key: 'admin-subscription-repair-stranded',
            title: 'Subscription repair left traders deactivated',
            body: `${stranded.length} trader(s) were deactivated by repairSubscriptions and could not be re-activated. Their market data is OFF until someone re-activates the subscription.`,
            context: {
              strandedUserIds: stranded.map(s => s.userId).slice(0, 25).join(', '),
              strandedCount: stranded.length,
              totalProcessed: usersWithVol.length,
            },
          }).catch(() => {})
        }

        return NextResponse.json({
          success: true,
          message:
            `Processed ${usersWithVol.length} users: ${created} created, ${repaired} repaired, ${failed} failed` +
            (stranded.length > 0
              ? ` — ⚠️ ${stranded.length} LEFT DEACTIVATED (data feed OFF, re-activate required)`
              : ''),
          total: usersWithVol.length,
          created,
          repaired,
          failed,
          stranded,
          results,
        })
      }

      default:
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
    }
  } catch (error: any) {
    console.error('[Admin Subscriptions] Error:', error)
    return NextResponse.json({ error: 'Failed: ' + error.message }, { status: 500 })
  }
}
