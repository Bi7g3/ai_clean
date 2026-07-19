namespace CleanArchitecture.Application.Common.Interfaces;

public interface ICacheableQuery<TResponse>
{
    string CacheKey { get; }
}
