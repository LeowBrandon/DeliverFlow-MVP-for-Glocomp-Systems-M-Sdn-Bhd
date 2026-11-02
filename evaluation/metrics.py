"""Evaluation statistics. Never turn self-confidence into measured accuracy."""
import math

def wilson(passed,total):
    if not total:return {'passed':0,'total':0,'observed_pct':None,'lower_95_pct':None,'upper_95_pct':None}
    p=passed/total;z=1.96;den=1+z*z/total
    center=(p+z*z/(2*total))/den
    half=z*math.sqrt(p*(1-p)/total+z*z/(4*total*total))/den
    return {'passed':passed,'total':total,'observed_pct':round(p*100,2),'lower_95_pct':round((center-half)*100,2),'upper_95_pct':round((center+half)*100,2)}

def percentile(values,q):
    a=sorted(values)
    return a[max(0,math.ceil(len(a)*q)-1)] if a else None

def calibration(pairs):
    """Raw field-score reliability diagnostic, not a fitted/calibrated predictor."""
    pairs=[(float(s),int(y)) for s,y in pairs if s is not None and 0<=s<=1]
    bins=[]
    for lo,hi in [(0,.5),(.5,.8),(.8,.9),(.9,.95),(.95,1.000001)]:
        group=[(s,y) for s,y in pairs if lo<=s<hi]
        bins.append({'from':lo,'to':min(hi,1),'count':len(group),'mean_raw_score':sum(s for s,y in group)/len(group) if group else None,
         'observed_field_match_pct':round(sum(y for s,y in group)/len(group)*100,2) if group else None})
    return {'field_count':len(pairs),'brier_score':sum((s-y)**2 for s,y in pairs)/len(pairs) if pairs else None,
     'ece':sum(b['count']/len(pairs)*abs(b['mean_raw_score']-b['observed_field_match_pct']/100) for b in bins if b['count']) if pairs else None,
     'bins':bins,'note':'Raw line-associated recognizer scores versus exact field matches. Small correlated synthetic samples cannot establish client calibration; missing reads have score zero.'}
